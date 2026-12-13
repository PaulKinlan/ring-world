;; Hand-written WebAssembly Text (WAT) deterministic 768x512 SDF glyph atlas rasterizer
;; for `@arcward/render` (`packages/render/src/inscriptions/wasm/atlas-kernel.wat`, #1840).
;;
;; Strictly <= 4,096 bytes compiled (`new WebAssembly.Module` synchronous load on
;; main thread, Web Workers, and Node) with ZERO external imports and IEEE-754 f64 parity.
;;
;; Memory layout (8 pages = 524,288 B):
;;   0     .. 95     : CELL_OFFSET[24] (i32 byte offset into STROKES)
;;   96    .. 191    : CELL_COUNT[24]  (i32 stroke count per concept slot 0..23)
;;   256   .. 64255  : STROKES[800]    (80 B = 10 * f64 per stroke)
;;     +0  kind (0=dot, 1=line, 2=arc)
;;     +8  cx | x1
;;     +16 cy | y1
;;     +24 r  | vx
;;     +32 s  | vy
;;     +40 len (<0 full) | lenSq
;;     +48 ax | invLenSq
;;     +56 ay
;;     +64 bx
;;     +72 by
;;   65536 .. 458751 : OUT_ATLAS (768 * 512 = 393,216 u8 texels)
(module
  (memory (export "mem") 8 8)

  (func $clamp01 (param $x f64) (result f64)
    (if (result f64) (f64.ne (local.get $x) (local.get $x))
      (then (f64.const 0))
      (else (f64.min (f64.const 1) (f64.max (f64.const 0) (local.get $x))))
    )
  )

  ;; Wrap angle in radians into [0, 2*pi) matching JS `(m = r % TAU) < 0 ? m + TAU : m`
  (func $wrap02pi (param $rad f64) (result f64)
    (local $tau f64)
    (local $m f64)
    (local.set $tau (f64.const 6.283185307179586))
    (local.set $m
      (f64.sub
        (local.get $rad)
        (f64.mul (f64.trunc (f64.div (local.get $rad) (local.get $tau))) (local.get $tau))
      )
    )
    (if (f64.lt (local.get $m) (f64.const 0))
      (then (local.set $m (f64.add (local.get $m) (local.get $tau))))
    )
    (local.get $m)
  )

  ;; Fast minimax-grade atan(u) on u in [0, tan(pi/8)] (~0.41421356), error < 3e-9 rad
  (func $atan_small (param $u f64) (result f64)
    (local $u2 f64)
    (local $p f64)
    (local.set $u2 (f64.mul (local.get $u) (local.get $u)))
    (local.set $p (f64.const -0.058823529411764705)) ;; -1/17
    (local.set $p (f64.add (f64.const 0.06666666666666667) (f64.mul (local.get $u2) (local.get $p)))) ;; +1/15
    (local.set $p (f64.add (f64.const -0.07692307692307693) (f64.mul (local.get $u2) (local.get $p)))) ;; -1/13
    (local.set $p (f64.add (f64.const 0.09090909090909091) (f64.mul (local.get $u2) (local.get $p)))) ;; +1/11
    (local.set $p (f64.add (f64.const -0.1111111111111111) (f64.mul (local.get $u2) (local.get $p)))) ;; -1/9
    (local.set $p (f64.add (f64.const 0.14285714285714285) (f64.mul (local.get $u2) (local.get $p)))) ;; +1/7
    (local.set $p (f64.add (f64.const -0.2) (f64.mul (local.get $u2) (local.get $p)))) ;; -1/5
    (local.set $p (f64.add (f64.const 0.3333333333333333) (f64.mul (local.get $u2) (local.get $p)))) ;; +1/3
    (f64.sub (local.get $u) (f64.mul (f64.mul (local.get $u) (local.get $u2)) (local.get $p)))
  )

  ;; Full-quadrant atan2(y, x) matching Math.atan2 to < 3e-9 rad
  (func $atan2 (param $y f64) (param $x f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $swap i32)
    (local $den f64)
    (local $z f64)
    (local $a f64)
    (if (i32.and (f64.eq (local.get $x) (f64.const 0)) (f64.eq (local.get $y) (f64.const 0)))
      (then (return (f64.const 0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (local.set $swap (f64.gt (local.get $ay) (local.get $ax)))
    (local.set $den (select (local.get $ay) (local.get $ax) (local.get $swap)))
    (local.set $z
      (f64.div
        (select (local.get $ax) (local.get $ay) (local.get $swap))
        (local.get $den)
      )
    )
    (if (f64.gt (local.get $z) (f64.const 0.41421356237309503))
      (then
        (local.set $a
          (f64.add
            (f64.const 0.7853981633974483)
            (call $atan_small
              (f64.div
                (f64.sub (local.get $z) (f64.const 1))
                (f64.add (local.get $z) (f64.const 1))
              )
            )
          )
        )
      )
      (else
        (local.set $a (call $atan_small (local.get $z)))
      )
    )
    (if (local.get $swap)
      (then (local.set $a (f64.sub (f64.const 1.5707963267948966) (local.get $a))))
    )
    (if (f64.lt (local.get $x) (f64.const 0))
      (then (local.set $a (f64.sub (f64.const 3.141592653589793) (local.get $a))))
    )
    (if (f64.lt (local.get $y) (f64.const 0))
      (then (local.set $a (f64.neg (local.get $a))))
    )
    (local.get $a)
  )

  (func (export "rasterizeAtlas")
    (local $idx i32)
    (local $count i32)
    (local $sBase i32)
    (local $sEnd i32)
    (local $sPtr i32)
    (local $origX i32)
    (local $origY i32)
    (local $y i32)
    (local $x i32)
    (local $rowPtr i32)
    (local $u f64)
    (local $v f64)
    (local $minSdf f64)
    (local $d f64)
    (local $kind f64)
    (local $dx f64)
    (local $dy f64)
    (local $vx f64)
    (local $vy f64)
    (local $lenSq f64)
    (local $t f64)
    (local $r f64)
    (local $arcLen f64)
    (local $ang f64)
    (local $rel f64)
    (local $d2a f64)
    (local $d2b f64)
    (local $dist f64)
    (local $norm f64)
    (local $byteVal i32)
    (local $zeroPtr i32)

    ;; Zero 768x512 output region cleanly in 64-bit chunks (393,216 B = 49,152 * 8 B)
    (local.set $zeroPtr (i32.const 65536))
    (loop $clearLoop
      (i64.store (local.get $zeroPtr) (i64.const 0))
      (local.set $zeroPtr (i32.add (local.get $zeroPtr) (i32.const 8)))
      (br_if $clearLoop (i32.lt_u (local.get $zeroPtr) (i32.const 458752)))
    )

    (local.set $idx (i32.const 0))
    (loop $cellLoop
      (local.set $count (i32.load (i32.add (i32.const 96) (i32.shl (local.get $idx) (i32.const 2)))))
      (if (i32.gt_s (local.get $count) (i32.const 0))
        (then
          (local.set $sBase (i32.load (i32.shl (local.get $idx) (i32.const 2))))
          (local.set $sEnd (i32.add (local.get $sBase) (i32.mul (local.get $count) (i32.const 80))))
          (local.set $origX (i32.mul (i32.rem_u (local.get $idx) (i32.const 6)) (i32.const 128)))
          (local.set $origY (i32.mul (i32.div_u (local.get $idx) (i32.const 6)) (i32.const 128)))

          (local.set $y (i32.const 0))
          (loop $yLoop
            (local.set $v
              (f64.mul
                (f64.add (f64.convert_i32_s (local.get $y)) (f64.const 0.5))
                (f64.const 0.0078125)
              )
            )
            (local.set $rowPtr
              (i32.add
                (i32.const 65536)
                (i32.add
                  (i32.mul (i32.add (local.get $origY) (local.get $y)) (i32.const 768))
                  (local.get $origX)
                )
              )
            )

            (local.set $x (i32.const 0))
            (loop $xLoop
              (local.set $u
                (f64.mul
                  (f64.add (f64.convert_i32_s (local.get $x)) (f64.const 0.5))
                  (f64.const 0.0078125)
                )
              )
              (local.set $minSdf (f64.const 1.0))

              (local.set $sPtr (local.get $sBase))
              (loop $strokeLoop
                (local.set $kind (f64.load (local.get $sPtr)))
                (if (f64.eq (local.get $kind) (f64.const 0))
                  (then
                    ;; dot: hypot(u - cx, v - cy) - r (skip outside r + 0.067 AABB/circle)
                    (local.set $dx (f64.sub (local.get $u) (f64.load offset=8 (local.get $sPtr))))
                    (local.set $dy (f64.sub (local.get $v) (f64.load offset=16 (local.get $sPtr))))
                    (local.set $r (f64.load offset=24 (local.get $sPtr)))
                    (local.set $t (f64.add (local.get $r) (f64.const 0.067)))
                    (if (i32.and (f64.le (f64.abs (local.get $dx)) (local.get $t)) (f64.le (f64.abs (local.get $dy)) (local.get $t)))
                      (then
                        (local.set $d2a (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
                        (if (f64.le (local.get $d2a) (f64.mul (local.get $t) (local.get $t)))
                          (then
                            (local.set $d (f64.sub (f64.sqrt (local.get $d2a)) (local.get $r)))
                            (if (f64.lt (local.get $d) (local.get $minSdf))
                              (then (local.set $minSdf (local.get $d)))
                            )
                          )
                        )
                      )
                    )
                  )
                  (else
                    (if (f64.eq (local.get $kind) (f64.const 1))
                      (then
                        ;; line: pointToSegmentDist - 0.032 (skip outside segment AABB + 0.10 margin)
                        (local.set $dx (f64.sub (local.get $u) (f64.load offset=8 (local.get $sPtr))))
                        (local.set $dy (f64.sub (local.get $v) (f64.load offset=16 (local.get $sPtr))))
                        (local.set $vx (f64.load offset=24 (local.get $sPtr)))
                        (local.set $vy (f64.load offset=32 (local.get $sPtr)))
                        (if
                          (i32.and
                            (f64.le
                              (f64.abs (f64.sub (local.get $dx) (f64.mul (local.get $vx) (f64.const 0.5))))
                              (f64.add (f64.mul (f64.abs (local.get $vx)) (f64.const 0.5)) (f64.const 0.10))
                            )
                            (f64.le
                              (f64.abs (f64.sub (local.get $dy) (f64.mul (local.get $vy) (f64.const 0.5))))
                              (f64.add (f64.mul (f64.abs (local.get $vy)) (f64.const 0.5)) (f64.const 0.10))
                            )
                          )
                          (then
                            (local.set $lenSq (f64.load offset=40 (local.get $sPtr)))
                            (if (f64.le (local.get $lenSq) (f64.const 1e-10))
                              (then
                                (local.set $dist
                                  (f64.sqrt (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
                                )
                              )
                              (else
                                (local.set $t
                                  (call $clamp01
                                    (f64.mul
                                      (f64.add (f64.mul (local.get $dx) (local.get $vx)) (f64.mul (local.get $dy) (local.get $vy)))
                                      (f64.load offset=48 (local.get $sPtr))
                                    )
                                  )
                                )
                                (local.set $dx (f64.sub (local.get $dx) (f64.mul (local.get $vx) (local.get $t))))
                                (local.set $dy (f64.sub (local.get $dy) (f64.mul (local.get $vy) (local.get $t))))
                                (local.set $dist
                                  (f64.sqrt (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
                                )
                              )
                            )
                            (local.set $d (f64.sub (local.get $dist) (f64.const 0.032)))
                            (if (f64.lt (local.get $d) (local.get $minSdf))
                              (then (local.set $minSdf (local.get $d)))
                            )
                          )
                        )
                      )
                      (else
                        ;; arc: pointToArcDist - 0.032 (skip outside annular band [r-0.10, r+0.10])
                        (local.set $dx (f64.sub (local.get $u) (f64.load offset=8 (local.get $sPtr))))
                        (local.set $dy (f64.sub (local.get $v) (f64.load offset=16 (local.get $sPtr))))
                        (local.set $r (f64.load offset=24 (local.get $sPtr)))
                        (local.set $t (f64.add (local.get $r) (f64.const 0.10)))
                        (if (i32.and (f64.le (f64.abs (local.get $dx)) (local.get $t)) (f64.le (f64.abs (local.get $dy)) (local.get $t)))
                          (then
                            (local.set $d2a (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
                            (if (f64.le (local.get $d2a) (f64.mul (local.get $t) (local.get $t)))
                              (then
                                (local.set $d2b (f64.sub (local.get $r) (f64.const 0.10)))
                                (if
                                  (i32.or
                                    (f64.le (local.get $d2b) (f64.const 0.0))
                                    (f64.ge (local.get $d2a) (f64.mul (local.get $d2b) (local.get $d2b)))
                                  )
                                  (then
                                    (local.set $arcLen (f64.load offset=40 (local.get $sPtr)))
                                    (if (f64.lt (local.get $arcLen) (f64.const 0))
                                      (then
                                        (local.set $dist (f64.abs (f64.sub (f64.sqrt (local.get $d2a)) (local.get $r))))
                                      )
                                      (else
                                        (local.set $ang (call $wrap02pi (call $atan2 (local.get $dy) (local.get $dx))))
                                        (local.set $rel (call $wrap02pi (f64.sub (local.get $ang) (f64.load offset=32 (local.get $sPtr)))))
                                        (if (f64.le (local.get $rel) (local.get $arcLen))
                                          (then
                                            (local.set $dist (f64.abs (f64.sub (f64.sqrt (local.get $d2a)) (local.get $r))))
                                          )
                                          (else
                                            (local.set $dx (f64.sub (local.get $u) (f64.load offset=48 (local.get $sPtr))))
                                            (local.set $dy (f64.sub (local.get $v) (f64.load offset=56 (local.get $sPtr))))
                                            (local.set $d2a (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
                                            (local.set $dx (f64.sub (local.get $u) (f64.load offset=64 (local.get $sPtr))))
                                            (local.set $dy (f64.sub (local.get $v) (f64.load offset=72 (local.get $sPtr))))
                                            (local.set $d2b (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))))
                                            (local.set $dist (f64.sqrt (f64.min (local.get $d2a) (local.get $d2b))))
                                          )
                                        )
                                      )
                                    )
                                    (local.set $d (f64.sub (local.get $dist) (f64.const 0.032)))
                                    (if (f64.lt (local.get $d) (local.get $minSdf))
                                      (then (local.set $minSdf (local.get $d)))
                                    )
                                  )
                                )
                              )
                            )
                          )
                        )
                      )
                    )
                  )
                )
                (local.set $sPtr (i32.add (local.get $sPtr) (i32.const 80)))
                (br_if $strokeLoop (i32.lt_u (local.get $sPtr) (local.get $sEnd)))
              )

              ;; norm = 128 - (minSdf / 0.065) * 127
              (local.set $norm
                (f64.sub
                  (f64.const 128.0)
                  (f64.mul (f64.div (local.get $minSdf) (f64.const 0.065)) (f64.const 127.0))
                )
              )
              (if (i32.or (f64.ne (local.get $norm) (local.get $norm)) (f64.le (local.get $norm) (f64.const 0.0)))
                (then (local.set $byteVal (i32.const 0)))
                (else
                  (if (f64.ge (local.get $norm) (f64.const 255.0))
                    (then (local.set $byteVal (i32.const 255)))
                    (else
                      (local.set $byteVal
                        (i32.trunc_f64_s (f64.floor (f64.add (local.get $norm) (f64.const 0.5))))
                      )
                    )
                  )
                )
              )
              (i32.store8 (i32.add (local.get $rowPtr) (local.get $x)) (local.get $byteVal))

              (local.set $x (i32.add (local.get $x) (i32.const 1)))
              (br_if $xLoop (i32.lt_u (local.get $x) (i32.const 128)))
            )

            (local.set $y (i32.add (local.get $y) (i32.const 1)))
            (br_if $yLoop (i32.lt_u (local.get $y) (i32.const 128)))
          )
        )
      )

      (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
      (br_if $cellLoop (i32.lt_u (local.get $idx) (i32.const 24)))
    )
  )
)
