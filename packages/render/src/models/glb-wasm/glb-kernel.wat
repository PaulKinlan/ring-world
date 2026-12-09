;; Standalone zero-import WAT/WASM kernel for Arcward runtime `.glb` binary unpacking,
;; vertex finiteness + tight bounds computation, and vertex index range verification (#1963).
;;
;; Linear memory layout (16 fixed 64 KiB pages = 1,048,576 B):
;;   0x00000..0x00037 (56 B) : Bounds accumulators [minX, minY, minZ, maxX, maxY, maxZ, maxR2] (f64 x 7)
;;   0x00040..0xFFFFF        : Chunk input scratch (starts at byte 64 = IN_OFFSET):
;;     - deinterleave_and_bounds: <= 16,384 interleaved 24 B vertices -> 0x00040..0x06003F (393,216 B)
;;       OUT_POS = 0x060040 (196,608 B), OUT_NRM = 0x090040 (65,536 B),
;;       OUT_UV  = 0x0A0040 (65,536 B),  OUT_MSK = 0x0B0040 (65,536 B, ends 0x0C0040)
;;     - scan_tight_bounds:       <= 87,376 tightly packed vec3<f32> positions
;;     - verify_u16_indices:      <= 524,256 uint16 indices
;;     - verify_u32_indices:      <= 262,128 uint32 indices

(module
  (memory (export "memory") 16 16)

  ;; Validates finite f32 vec3 components and updates [minX..maxR2] at 0x0000.
  ;; Returns -1 on success or the first non-finite local vertex index (>= 0).
  (func $scan_bounds (param $basePtr i32) (param $count i32) (param $reset i32) (result i32)
    (local $i i32)
    (local $ptr i32)
    (local $bx i32)
    (local $by i32)
    (local $bz i32)
    (local $x f64)
    (local $y f64)
    (local $z f64)
    (local $r2 f64)
    (local $minX f64)
    (local $minY f64)
    (local $minZ f64)
    (local $maxX f64)
    (local $maxY f64)
    (local $maxZ f64)
    (local $maxR2 f64)

    (if (local.get $reset)
      (then
        (local.set $minX (f64.const inf))
        (local.set $minY (f64.const inf))
        (local.set $minZ (f64.const inf))
        (local.set $maxX (f64.const -inf))
        (local.set $maxY (f64.const -inf))
        (local.set $maxZ (f64.const -inf))
        (local.set $maxR2 (f64.const 0))
      )
      (else
        (local.set $minX (f64.load offset=0 (i32.const 0)))
        (local.set $minY (f64.load offset=8 (i32.const 0)))
        (local.set $minZ (f64.load offset=16 (i32.const 0)))
        (local.set $maxX (f64.load offset=24 (i32.const 0)))
        (local.set $maxY (f64.load offset=32 (i32.const 0)))
        (local.set $maxZ (f64.load offset=40 (i32.const 0)))
        (local.set $maxR2 (f64.load offset=48 (i32.const 0)))
      )
    )

    (local.set $ptr (local.get $basePtr))
    (local.set $i (i32.const 0))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $count)))

        (local.set $bx (i32.load offset=0 align=1 (local.get $ptr)))
        (local.set $by (i32.load offset=4 align=1 (local.get $ptr)))
        (local.set $bz (i32.load offset=8 align=1 (local.get $ptr)))

        ;; Reject NaN / +-Infinity (IEEE-754 f32 exponent bits == 0xff).
        (if
          (i32.or
            (i32.eq (i32.and (local.get $bx) (i32.const 0x7f800000)) (i32.const 0x7f800000))
            (i32.or
              (i32.eq (i32.and (local.get $by) (i32.const 0x7f800000)) (i32.const 0x7f800000))
              (i32.eq (i32.and (local.get $bz) (i32.const 0x7f800000)) (i32.const 0x7f800000))
            )
          )
          (then (return (local.get $i)))
        )

        ;; Promote to f64 to match Float32Array -> JS number bounds parity bit-for-bit.
        (local.set $x (f64.promote_f32 (f32.reinterpret_i32 (local.get $bx))))
        (local.set $y (f64.promote_f32 (f32.reinterpret_i32 (local.get $by))))
        (local.set $z (f64.promote_f32 (f32.reinterpret_i32 (local.get $bz))))

        (if (f64.lt (local.get $x) (local.get $minX)) (then (local.set $minX (local.get $x))))
        (if (f64.lt (local.get $y) (local.get $minY)) (then (local.set $minY (local.get $y))))
        (if (f64.lt (local.get $z) (local.get $minZ)) (then (local.set $minZ (local.get $z))))
        (if (f64.gt (local.get $x) (local.get $maxX)) (then (local.set $maxX (local.get $x))))
        (if (f64.gt (local.get $y) (local.get $maxY)) (then (local.set $maxY (local.get $y))))
        (if (f64.gt (local.get $z) (local.get $maxZ)) (then (local.set $maxZ (local.get $z))))

        (local.set $r2
          (f64.add
            (f64.add
              (f64.mul (local.get $x) (local.get $x))
              (f64.mul (local.get $y) (local.get $y))
            )
            (f64.mul (local.get $z) (local.get $z))
          )
        )
        (if (f64.gt (local.get $r2) (local.get $maxR2)) (then (local.set $maxR2 (local.get $r2))))

        (local.set $ptr (i32.add (local.get $ptr) (i32.const 12)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (f64.store offset=0 (i32.const 0) (local.get $minX))
    (f64.store offset=8 (i32.const 0) (local.get $minY))
    (f64.store offset=16 (i32.const 0) (local.get $minZ))
    (f64.store offset=24 (i32.const 0) (local.get $maxX))
    (f64.store offset=32 (i32.const 0) (local.get $maxY))
    (f64.store offset=40 (i32.const 0) (local.get $maxZ))
    (f64.store offset=48 (i32.const 0) (local.get $maxR2))
    (i32.const -1)
  )

  ;; De-interleaves <= 16,384 24 B MODEL_VERTEX_LAYOUT vertices from IN_OFFSET (64) into planar
  ;; OUT_POS / OUT_NRM / OUT_UV / OUT_MSK regions and checks finiteness + accumulates tight bounds.
  (func (export "deinterleave_and_bounds") (param $count i32) (param $reset i32) (result i32)
    (local $i i32)
    (local $inPtr i32)
    (local $posPtr i32)
    (local $nrmPtr i32)
    (local $uvPtr i32)
    (local $mskPtr i32)

    (if (i32.gt_u (local.get $count) (i32.const 16384))
      (then (return (i32.const -2)))
    )

    (local.set $inPtr (i32.const 64))
    (local.set $posPtr (i32.const 393280))
    (local.set $nrmPtr (i32.add (local.get $posPtr) (i32.mul (local.get $count) (i32.const 12))))
    (local.set $uvPtr (i32.add (local.get $nrmPtr) (i32.mul (local.get $count) (i32.const 4))))
    (local.set $mskPtr (i32.add (local.get $uvPtr) (i32.mul (local.get $count) (i32.const 4))))
    (local.set $i (i32.const 0))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $count)))
        ;; Copy 12 B position as three 32-bit words, plus 4 B each for normalsOct, uvs, masks.
        (i32.store offset=0 (local.get $posPtr) (i32.load offset=0 align=1 (local.get $inPtr)))
        (i32.store offset=4 (local.get $posPtr) (i32.load offset=4 align=1 (local.get $inPtr)))
        (i32.store offset=8 (local.get $posPtr) (i32.load offset=8 align=1 (local.get $inPtr)))
        (i32.store (local.get $nrmPtr) (i32.load offset=12 align=1 (local.get $inPtr)))
        (i32.store (local.get $uvPtr) (i32.load offset=16 align=1 (local.get $inPtr)))
        (i32.store (local.get $mskPtr) (i32.load offset=20 align=1 (local.get $inPtr)))

        (local.set $inPtr (i32.add (local.get $inPtr) (i32.const 24)))
        (local.set $posPtr (i32.add (local.get $posPtr) (i32.const 12)))
        (local.set $nrmPtr (i32.add (local.get $nrmPtr) (i32.const 4)))
        (local.set $uvPtr (i32.add (local.get $uvPtr) (i32.const 4)))
        (local.set $mskPtr (i32.add (local.get $mskPtr) (i32.const 4)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )

    (call $scan_bounds (i32.const 393280) (local.get $count) (local.get $reset))
  )

  ;; Validates finiteness + accumulates bounds on <= 87,376 tightly packed vec3<f32> positions
  ;; placed at IN_OFFSET (64).
  (func (export "scan_tight_bounds") (param $count i32) (param $reset i32) (result i32)
    (if (i32.gt_u (local.get $count) (i32.const 87376))
      (then (return (i32.const -2)))
    )
    (call $scan_bounds (i32.const 64) (local.get $count) (local.get $reset))
  )

  ;; Verifies `count` uint16 vertex indices at IN_OFFSET (64) are strictly < vertexCount.
  (func (export "verify_u16_indices") (param $count i32) (param $vertexCount i32) (result i32)
    (local $i i32)
    (local $ptr i32)
    (local $pair i32)

    (if (i32.gt_u (local.get $count) (i32.const 524256))
      (then (return (i32.const -2)))
    )

    (local.set $i (i32.const 0))
    (local.set $ptr (i32.const 64))

    (block $donePairs
      (loop $loopPairs
        (br_if $donePairs (i32.ge_u (i32.add (local.get $i) (i32.const 1)) (local.get $count)))
        (local.set $pair (i32.load align=2 (local.get $ptr)))
        (if (i32.ge_u (i32.and (local.get $pair) (i32.const 0xffff)) (local.get $vertexCount))
          (then (return (local.get $i)))
        )
        (if (i32.ge_u (i32.shr_u (local.get $pair) (i32.const 16)) (local.get $vertexCount))
          (then (return (i32.add (local.get $i) (i32.const 1))))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 2)))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
        (br $loopPairs)
      )
    )

    (if (i32.lt_u (local.get $i) (local.get $count))
      (then
        (if (i32.ge_u (i32.load16_u align=2 (local.get $ptr)) (local.get $vertexCount))
          (then (return (local.get $i)))
        )
      )
    )
    (i32.const -1)
  )

  ;; Verifies `count` uint32 vertex indices at IN_OFFSET (64) are strictly < vertexCount.
  (func (export "verify_u32_indices") (param $count i32) (param $vertexCount i32) (result i32)
    (local $i i32)
    (local $ptr i32)

    (if (i32.gt_u (local.get $count) (i32.const 262128))
      (then (return (i32.const -2)))
    )

    (local.set $i (i32.const 0))
    (local.set $ptr (i32.const 64))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_u (local.get $i) (local.get $count)))
        (if (i32.ge_u (i32.load align=4 (local.get $ptr)) (local.get $vertexCount))
          (then (return (local.get $i)))
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
        (br $loop)
      )
    )
    (i32.const -1)
  )
)
