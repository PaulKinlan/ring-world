;; Hand-written zero-import WAT/WASM DSP kernel for `@arcward/audio` `WindVoice`
;; (`packages/audio/src/worklet/wind-voice.ts`).
;;
;; Stereo Zavalishin TPT state-variable low-pass filtered xorshift32 noise with
;; per-sample strength smoothing, quadratic gain, and denormal flushing.
;; Strictly <= 4,096 B with zero imports for synchronous compilation inside AudioWorkletGlobalScope.
(module
  ;; Memory layout (2 pages = 128 KiB, fixed):
  ;;   0..3     rngL  (u32)
  ;;   4..7     rngR  (u32)
  ;;   8..15    ic1L  (f64)
  ;;   16..23   ic2L  (f64)
  ;;   24..31   ic1R  (f64)
  ;;   32..39   ic2R  (f64)
  ;;   40..47   st    (f64)
  ;;   64..16447     outL (f32[4096])
  ;;   16448..32831  outR (f32[4096])
  (memory (export "mem") 2 16)

  ;; Flushes subnormals / |x| <= 1e-20 / non-finite values to +0.0, matching TS `flushDenormal`.
  (func $flush (param $x f64) (result f64)
    (if (result f64)
      (i32.and
        (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
        (i32.or
          (f64.gt (local.get $x) (f64.const 1e-20))
          (f64.lt (local.get $x) (f64.const -1e-20))
        )
      )
      (then (local.get $x))
      (else (f64.const 0.0))
    )
  )

  ;; Renders `count` (clamped to [0, 4096]) frames into `outL` (and `outR` if `stereo != 0`).
  ;; Reads initial state from mem[0..47] and writes updated state back to mem[0..47].
  (func (export "renderWind")
    (param $count i32)
    (param $stereo i32)
    (param $safeTarget f64)
    (param $k f64)
    (param $a1 f64)
    (param $a2 f64)
    (param $a3 f64)
    (param $gust f64)
    (result i32)

    (local $n i32)
    (local $i i32)
    (local $off i32)
    (local $rngL i32)
    (local $rngR i32)
    (local $ic1L f64)
    (local $ic2L f64)
    (local $ic1R f64)
    (local $ic2R f64)
    (local $st f64)
    (local $s f64)
    (local $amp f64)
    (local $v0 f64)
    (local $v1 f64)
    (local $v2 f64)
    (local $v3 f64)
    (local $y f64)

    (local.set $n
      (select (local.get $count) (i32.const 0) (i32.gt_s (local.get $count) (i32.const 0)))
    )
    (local.set $n
      (select (local.get $n) (i32.const 4096) (i32.le_s (local.get $n) (i32.const 4096)))
    )
    (if (i32.eqz (local.get $n))
      (then (return (i32.const 0)))
    )

    (local.set $rngL (i32.load (i32.const 0)))
    (local.set $rngR (i32.load (i32.const 4)))
    (local.set $ic1L (f64.load (i32.const 8)))
    (local.set $ic2L (f64.load (i32.const 16)))
    (local.set $ic1R (f64.load (i32.const 24)))
    (local.set $ic2R (f64.load (i32.const 32)))
    (local.set $st (f64.load (i32.const 40)))

    (local.set $i (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $n)))

        (local.set $st
          (f64.add
            (local.get $st)
            (f64.mul (f64.sub (local.get $safeTarget) (local.get $st)) (local.get $k))
          )
        )
        ;; Match `clamp01(st)` = `!(st > 0) ? 0 : Math.min(st, 1)` bit-for-bit.
        (local.set $s
          (select
            (f64.min (local.get $st) (f64.const 1.0))
            (f64.const 0.0)
            (f64.gt (local.get $st) (f64.const 0.0))
          )
        )
        (local.set $amp
          (f64.mul
            (f64.add
              (f64.const 0.03)
              (f64.mul (f64.const 0.27) (f64.mul (local.get $s) (local.get $s)))
            )
            (local.get $gust)
          )
        )

        ;; Left channel: xorshift32 noise -> Zavalishin TPT SVF low-pass
        (local.set $rngL (i32.xor (local.get $rngL) (i32.shl (local.get $rngL) (i32.const 13))))
        (local.set $rngL (i32.xor (local.get $rngL) (i32.shr_u (local.get $rngL) (i32.const 17))))
        (local.set $rngL (i32.xor (local.get $rngL) (i32.shl (local.get $rngL) (i32.const 5))))
        ;; 0x1p-31 === 1 / 2147483648 (exact binary exponent shift, 0-ULP parity)
        (local.set $v0
          (f64.sub
            (f64.mul (f64.convert_i32_u (local.get $rngL)) (f64.const 0x1p-31))
            (f64.const 1.0)
          )
        )
        (local.set $v3 (f64.sub (local.get $v0) (local.get $ic2L)))
        (local.set $v1
          (f64.add
            (f64.mul (local.get $a1) (local.get $ic1L))
            (f64.mul (local.get $a2) (local.get $v3))
          )
        )
        (local.set $v2
          (f64.add
            (local.get $ic2L)
            (f64.add
              (f64.mul (local.get $a2) (local.get $ic1L))
              (f64.mul (local.get $a3) (local.get $v3))
            )
          )
        )
        (local.set $ic1L (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1L)))
        (local.set $ic2L (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2L)))
        (local.set $y (f64.mul (local.get $v2) (local.get $amp)))
        (local.set $off (i32.shl (local.get $i) (i32.const 2)))
        (f32.store offset=64 (local.get $off)
          (f32.demote_f64
            (select
              (local.get $y)
              (f64.const 0.0)
              (i32.or (f64.gt (local.get $y) (f64.const 1e-20)) (f64.lt (local.get $y) (f64.const -1e-20)))
            )
          )
        )

        ;; Right channel when stereo != 0
        (if (local.get $stereo)
          (then
            (local.set $rngR (i32.xor (local.get $rngR) (i32.shl (local.get $rngR) (i32.const 13))))
            (local.set $rngR (i32.xor (local.get $rngR) (i32.shr_u (local.get $rngR) (i32.const 17))))
            (local.set $rngR (i32.xor (local.get $rngR) (i32.shl (local.get $rngR) (i32.const 5))))
            (local.set $v0
              (f64.sub
                (f64.mul (f64.convert_i32_u (local.get $rngR)) (f64.const 0x1p-31))
                (f64.const 1.0)
              )
            )
            (local.set $v3 (f64.sub (local.get $v0) (local.get $ic2R)))
            (local.set $v1
              (f64.add
                (f64.mul (local.get $a1) (local.get $ic1R))
                (f64.mul (local.get $a2) (local.get $v3))
              )
            )
            (local.set $v2
              (f64.add
                (local.get $ic2R)
                (f64.add
                  (f64.mul (local.get $a2) (local.get $ic1R))
                  (f64.mul (local.get $a3) (local.get $v3))
                )
              )
            )
            (local.set $ic1R (f64.sub (f64.mul (f64.const 2.0) (local.get $v1)) (local.get $ic1R)))
            (local.set $ic2R (f64.sub (f64.mul (f64.const 2.0) (local.get $v2)) (local.get $ic2R)))
            (local.set $y (f64.mul (local.get $v2) (local.get $amp)))
            (f32.store offset=16448 (local.get $off)
              (f32.demote_f64
                (select
                  (local.get $y)
                  (f64.const 0.0)
                  (i32.or (f64.gt (local.get $y) (f64.const 1e-20)) (f64.lt (local.get $y) (f64.const -1e-20)))
                )
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (i32.store (i32.const 0) (local.get $rngL))
    (i32.store (i32.const 4) (local.get $rngR))
    (f64.store (i32.const 8) (call $flush (local.get $ic1L)))
    (f64.store (i32.const 16) (call $flush (local.get $ic2L)))
    (f64.store (i32.const 24) (call $flush (local.get $ic1R)))
    (f64.store (i32.const 32) (call $flush (local.get $ic2R)))
    (f64.store (i32.const 40) (local.get $st))
    (local.get $n)
  )
)
