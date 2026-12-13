;; Hand-written WebAssembly Naive Surface Nets kernel for @arcward/render/digging (#1094).
;; Bit-exact f64 geometry/normal/material parity with `packages/render/src/digging/surface-nets.ts`.
;; Compiled binary is strictly <= 4,096 bytes for synchronous `new WebAssembly.Module` on all threads.
;;
;; Linear memory layout:
;;   0..11    : EDGE_A[12] (u8)
;;   12..23   : EDGE_B[12] (u8)
;;   32..95   : scratch cornerVal[8] (f64)
;;   96..103  : scratch cornerMat[8] (u8)
;;   128..175 : output bounds[6] (f64: minS, minU, minH, maxS, maxU, maxH)
;;   256+     : caller-managed buffers (sdf, material, cellVertex, positions, normals, outMat, indices)
(module
  (memory (export "memory") 1 4096)

  ;; 12 cube edges (EDGE_A followed by EDGE_B)
  (data (i32.const 0)
    "\00\02\04\06\00\01\04\05\00\01\02\03"
    "\01\03\05\07\02\03\06\07\04\05\06\07")

  (func $is_finite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  ;; Matches JS `encodeSnorm8(v)`: finite check, clamp [-1, 1], floor(v * 127 + 0.5).
  (func $encode_snorm8 (param $v f64) (result i32)
    (if (i32.eqz (call $is_finite (local.get $v)))
      (then (return (i32.const 0)))
    )
    (i32.trunc_f64_s
      (f64.floor
        (f64.add
          (f64.mul (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (local.get $v))) (f64.const 127.0))
          (f64.const 0.5))))
  )

  (func $is_solid
    (param $sdfPtr i32) (param $idx i32) (param $isInt8 i32) (param $signI32 i32) (param $signF32 f32)
    (result i32)
    (if (result i32) (local.get $isInt8)
      (then
        (i32.ge_s
          (i32.mul (i32.load8_s (i32.add (local.get $sdfPtr) (local.get $idx))) (local.get $signI32))
          (i32.const 0)
        )
      )
      (else
        (f32.ge
          (f32.mul (f32.load (i32.add (local.get $sdfPtr) (i32.shl (local.get $idx) (i32.const 2)))) (local.get $signF32))
          (f32.const 0.0)
        )
      )
    )
  )

  (func $load_f32 (param $sdfPtr i32) (param $row i32) (param $gs i32) (param $signF32 f32) (result f32)
    (f32.mul (f32.load (i32.add (local.get $sdfPtr) (i32.shl (i32.add (local.get $row) (local.get $gs)) (i32.const 2)))) (local.get $signF32))
  )

  (func $update_bound (param $off i32) (param $v f64)
    (if (f64.lt (local.get $v) (f64.load (local.get $off)))
      (then (f64.store (local.get $off) (local.get $v)))
    )
    (if (f64.gt (local.get $v) (f64.load offset=24 (local.get $off)))
      (then (f64.store offset=24 (local.get $off) (local.get $v)))
    )
  )

  ;; Dominant solid corner material from scratch cornerMat[96..103] and bitmask `mask`.
  (func $pick_cell_material (param $mask i32) (param $foundationId i32) (result i32)
    (local $bestMat i32) (local $bestCount i32)
    (local $i i32) (local $j i32) (local $mat i32) (local $count i32)

    (block $done_i
      (loop $loop_i
        (br_if $done_i (i32.ge_u (local.get $i) (i32.const 8)))
        (if (i32.and (i32.shr_u (local.get $mask) (local.get $i)) (i32.const 1))
          (then
            (local.set $mat (i32.and (i32.load8_u (i32.add (i32.const 96) (local.get $i))) (i32.const 0x7f)))
            (if (i32.eq (local.get $mat) (local.get $foundationId))
              (then (return (i32.or (local.get $foundationId) (i32.const 0x80))))
            )
            (local.set $count (i32.const 1))
            (local.set $j (i32.add (local.get $i) (i32.const 1)))
            (block $done_j
              (loop $loop_j
                (br_if $done_j (i32.ge_u (local.get $j) (i32.const 8)))
                (if (i32.and
                      (i32.and (i32.shr_u (local.get $mask) (local.get $j)) (i32.const 1))
                      (i32.eq (i32.and (i32.load8_u (i32.add (i32.const 96) (local.get $j))) (i32.const 0x7f)) (local.get $mat)))
                  (then (local.set $count (i32.add (local.get $count) (i32.const 1))))
                )
                (local.set $j (i32.add (local.get $j) (i32.const 1)))
                (br $loop_j)
              )
            )
            (if (i32.or
                  (i32.gt_s (local.get $count) (local.get $bestCount))
                  (i32.and (i32.eq (local.get $count) (local.get $bestCount)) (i32.lt_s (local.get $mat) (local.get $bestMat))))
              (then
                (local.set $bestCount (local.get $count))
                (local.set $bestMat (local.get $mat))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_i)
      )
    )
    (local.get $bestMat)
  )

  ;; Emits one dual vertex for a crossing cell whose 8 f64 corners are in scratch [32..95].
  (func $emit_cell_vertex
    (param $mask i32) (param $foundationId i32)
    (param $matPtr i32) (param $row00 i32) (param $row01 i32) (param $row10 i32) (param $row11 i32)
    (param $gs0 i32) (param $gs1 i32)
    (param $originS f64) (param $originU f64) (param $originH f64) (param $cellWorldM f64)
    (param $posPtr i32) (param $normPtr i32) (param $outMatPtr i32) (param $vid i32)
    (local $e i32) (local $ea i32) (local $eb i32)
    (local $va f64) (local $vb f64) (local $denom f64) (local $rawT f64) (local $t f64)
    (local $ax f64) (local $ay f64) (local $az f64)
    (local $sumX f64) (local $sumY f64) (local $sumZ f64)
    (local $crossings i32)
    (local $invCross f64)
    (local $fx f64) (local $fy f64) (local $fz f64)
    (local $ix f64) (local $iy f64) (local $iz f64)
    (local $c0 f64) (local $c1 f64) (local $c2 f64) (local $c3 f64)
    (local $c4 f64) (local $c5 f64) (local $c6 f64) (local $c7 f64)
    (local $nx f64) (local $ny f64) (local $nz f64)
    (local $m f64) (local $rx f64) (local $ry f64) (local $rz f64) (local $len f64) (local $inv f64)
    (local $px f64) (local $py f64) (local $pz f64) (local $zero f64) (local $one f64)
    (local $posOut i32) (local $normOut i32) (local $m0 i32) (local $m1 i32)

    (local.set $zero (f64.const 0.0))
    (local.set $one (f64.const 1.0))

    ;; Load 8 corner materials into scratch [96..103]
    (local.set $m0 (i32.add (local.get $matPtr) (local.get $gs0)))
    (local.set $m1 (i32.add (local.get $matPtr) (local.get $gs1)))
    (i32.store8 (i32.const 96) (i32.load8_u (i32.add (local.get $m0) (local.get $row00))))
    (i32.store8 (i32.const 97) (i32.load8_u (i32.add (local.get $m1) (local.get $row00))))
    (i32.store8 (i32.const 98) (i32.load8_u (i32.add (local.get $m0) (local.get $row01))))
    (i32.store8 (i32.const 99) (i32.load8_u (i32.add (local.get $m1) (local.get $row01))))
    (i32.store8 (i32.const 100) (i32.load8_u (i32.add (local.get $m0) (local.get $row10))))
    (i32.store8 (i32.const 101) (i32.load8_u (i32.add (local.get $m1) (local.get $row10))))
    (i32.store8 (i32.const 102) (i32.load8_u (i32.add (local.get $m0) (local.get $row11))))
    (i32.store8 (i32.const 103) (i32.load8_u (i32.add (local.get $m1) (local.get $row11))))

    ;; 12-edge zero-crossing average
    (block $done_e
      (loop $loop_e
        (br_if $done_e (i32.ge_u (local.get $e) (i32.const 12)))
        (local.set $ea (i32.load8_u (local.get $e)))
        (local.set $eb (i32.load8_u (i32.add (i32.const 12) (local.get $e))))
        (if (i32.ne
              (i32.and (i32.shr_u (local.get $mask) (local.get $ea)) (i32.const 1))
              (i32.and (i32.shr_u (local.get $mask) (local.get $eb)) (i32.const 1)))
          (then
            (local.set $va (f64.load (i32.add (i32.const 32) (i32.shl (local.get $ea) (i32.const 3)))))
            (local.set $vb (f64.load (i32.add (i32.const 32) (i32.shl (local.get $eb) (i32.const 3)))))
            (local.set $denom (f64.sub (local.get $va) (local.get $vb)))
            (local.set $t (f64.const 0.5))
            (if (f64.ne (local.get $denom) (local.get $zero))
              (then
                (local.set $rawT (f64.div (local.get $va) (local.get $denom)))
                (if (f64.eq (f64.sub (local.get $rawT) (local.get $rawT)) (local.get $zero))
                  (then (local.set $t (f64.min (local.get $one) (f64.max (local.get $zero) (local.get $rawT)))))
                )
              )
            )
            (local.set $ax (f64.convert_i32_u (i32.and (local.get $ea) (i32.const 1))))
            (local.set $ay (f64.convert_i32_u (i32.and (i32.shr_u (local.get $ea) (i32.const 1)) (i32.const 1))))
            (local.set $az (f64.convert_i32_u (i32.and (i32.shr_u (local.get $ea) (i32.const 2)) (i32.const 1))))
            (local.set $sumX
              (f64.add (local.get $sumX)
                (f64.add (local.get $ax)
                  (f64.mul (f64.sub (f64.convert_i32_u (i32.and (local.get $eb) (i32.const 1))) (local.get $ax)) (local.get $t)))))
            (local.set $sumY
              (f64.add (local.get $sumY)
                (f64.add (local.get $ay)
                  (f64.mul (f64.sub (f64.convert_i32_u (i32.and (i32.shr_u (local.get $eb) (i32.const 1)) (i32.const 1))) (local.get $ay)) (local.get $t)))))
            (local.set $sumZ
              (f64.add (local.get $sumZ)
                (f64.add (local.get $az)
                  (f64.mul (f64.sub (f64.convert_i32_u (i32.and (i32.shr_u (local.get $eb) (i32.const 2)) (i32.const 1))) (local.get $az)) (local.get $t)))))
            (local.set $crossings (i32.add (local.get $crossings) (i32.const 1)))
          )
        )
        (local.set $e (i32.add (local.get $e) (i32.const 1)))
        (br $loop_e)
      )
    )

    (local.set $invCross (f64.div (local.get $one) (f64.convert_i32_s (local.get $crossings))))
    (local.set $fx (f64.mul (local.get $sumX) (local.get $invCross)))
    (local.set $fy (f64.mul (local.get $sumY) (local.get $invCross)))
    (local.set $fz (f64.mul (local.get $sumZ) (local.get $invCross)))

    (local.set $px (f64.add (local.get $originS) (f64.mul (local.get $fx) (local.get $cellWorldM))))
    (local.set $py (f64.add (local.get $originU) (f64.mul (local.get $fy) (local.get $cellWorldM))))
    (local.set $pz (f64.add (local.get $originH) (f64.mul (local.get $fz) (local.get $cellWorldM))))

    (local.set $posOut (i32.add (local.get $posPtr) (i32.mul (local.get $vid) (i32.const 12))))
    (f32.store (local.get $posOut) (f32.demote_f64 (local.get $px)))
    (f32.store offset=4 (local.get $posOut) (f32.demote_f64 (local.get $py)))
    (f32.store offset=8 (local.get $posOut) (f32.demote_f64 (local.get $pz)))

    ;; Update f64 bounds [128..175]
    (call $update_bound (i32.const 128) (local.get $px))
    (call $update_bound (i32.const 136) (local.get $py))
    (call $update_bound (i32.const 144) (local.get $pz))

    ;; Trilinear negative gradient normal
    (local.set $c0 (f64.load (i32.const 32)))
    (local.set $c1 (f64.load (i32.const 40)))
    (local.set $c2 (f64.load (i32.const 48)))
    (local.set $c3 (f64.load (i32.const 56)))
    (local.set $c4 (f64.load (i32.const 64)))
    (local.set $c5 (f64.load (i32.const 72)))
    (local.set $c6 (f64.load (i32.const 80)))
    (local.set $c7 (f64.load (i32.const 88)))
    (local.set $ix (f64.sub (local.get $one) (local.get $fx)))
    (local.set $iy (f64.sub (local.get $one) (local.get $fy)))
    (local.set $iz (f64.sub (local.get $one) (local.get $fz)))

    (local.set $nx
      (f64.neg
        (f64.add
          (f64.add
            (f64.mul (f64.mul (f64.sub (local.get $c1) (local.get $c0)) (local.get $iy)) (local.get $iz))
            (f64.mul (f64.mul (f64.sub (local.get $c3) (local.get $c2)) (local.get $fy)) (local.get $iz)))
          (f64.add
            (f64.mul (f64.mul (f64.sub (local.get $c5) (local.get $c4)) (local.get $iy)) (local.get $fz))
            (f64.mul (f64.mul (f64.sub (local.get $c7) (local.get $c6)) (local.get $fy)) (local.get $fz))))))

    (local.set $ny
      (f64.neg
        (f64.add
          (f64.add
            (f64.mul (f64.mul (f64.sub (local.get $c2) (local.get $c0)) (local.get $ix)) (local.get $iz))
            (f64.mul (f64.mul (f64.sub (local.get $c3) (local.get $c1)) (local.get $fx)) (local.get $iz)))
          (f64.add
            (f64.mul (f64.mul (f64.sub (local.get $c6) (local.get $c4)) (local.get $ix)) (local.get $fz))
            (f64.mul (f64.mul (f64.sub (local.get $c7) (local.get $c5)) (local.get $fx)) (local.get $fz))))))

    (local.set $nz
      (f64.neg
        (f64.add
          (f64.add
            (f64.mul (f64.mul (f64.sub (local.get $c4) (local.get $c0)) (local.get $ix)) (local.get $iy))
            (f64.mul (f64.mul (f64.sub (local.get $c5) (local.get $c1)) (local.get $fx)) (local.get $iy)))
          (f64.add
            (f64.mul (f64.mul (f64.sub (local.get $c6) (local.get $c2)) (local.get $ix)) (local.get $fy))
            (f64.mul (f64.mul (f64.sub (local.get $c7) (local.get $c3)) (local.get $fx)) (local.get $fy))))))

    ;; Overflow-safe hypot(nx, ny, nz)
    (if (i32.and (i32.and (call $is_finite (local.get $nx)) (call $is_finite (local.get $ny))) (call $is_finite (local.get $nz)))
      (then
        (local.set $m (f64.max (f64.abs (local.get $nx)) (f64.max (f64.abs (local.get $ny)) (f64.abs (local.get $nz)))))
        (if (f64.gt (local.get $m) (local.get $zero))
          (then
            (local.set $rx (f64.div (local.get $nx) (local.get $m)))
            (local.set $ry (f64.div (local.get $ny) (local.get $m)))
            (local.set $rz (f64.div (local.get $nz) (local.get $m)))
            (local.set $len
              (f64.mul (local.get $m)
                (f64.sqrt
                  (f64.add (f64.add (f64.mul (local.get $rx) (local.get $rx)) (f64.mul (local.get $ry) (local.get $ry)))
                    (f64.mul (local.get $rz) (local.get $rz))))))
          )
        )
      )
    )

    (local.set $normOut (i32.add (local.get $normPtr) (i32.shl (local.get $vid) (i32.const 2))))
    (if (i32.and (call $is_finite (local.get $len)) (f64.gt (local.get $len) (f64.const 1e-12)))
      (then
        (local.set $inv (f64.div (local.get $one) (local.get $len)))
        (i32.store8 (local.get $normOut) (call $encode_snorm8 (f64.mul (local.get $nx) (local.get $inv))))
        (i32.store8 offset=1 (local.get $normOut) (call $encode_snorm8 (f64.mul (local.get $ny) (local.get $inv))))
        (i32.store8 offset=2 (local.get $normOut) (call $encode_snorm8 (f64.mul (local.get $nz) (local.get $inv))))
        (i32.store8 offset=3 (local.get $normOut) (i32.const 0))
      )
      (else
        (i32.store (local.get $normOut) (i32.const 0x007f0000))
      )
    )

    (i32.store8 (i32.add (local.get $outMatPtr) (local.get $vid)) (call $pick_cell_material (local.get $mask) (local.get $foundationId)))
  )

  ;; Pass 1: emit dual vertices for all sign-changing cells, returning vertexCount.
  (func $pass1 (export "pass1")
    (param $sdfPtr i32) (param $matPtr i32) (param $cellPtr i32)
    (param $posPtr i32) (param $normPtr i32) (param $outMatPtr i32)
    (param $size i32) (param $pad i32) (param $span i32) (param $step i32)
    (param $isInt8 i32) (param $signI32 i32) (param $foundationId i32) (param $voxelSizeM f64)
    (result i32)
    (local $sliceStride i32) (local $cellDim i32) (local $cellSlice i32) (local $baseG i32)
    (local $cellWorldM f64) (local $signF32 f32)
    (local $ch i32) (local $cu i32) (local $cs i32)
    (local $gh0 i32) (local $gu0 i32) (local $gs0 i32) (local $gs1 i32)
    (local $zh0 i32) (local $zh1 i32) (local $yu0 i32) (local $yu1 i32)
    (local $row00 i32) (local $row01 i32) (local $row10 i32) (local $row11 i32)
    (local $cellBaseH i32) (local $cellBaseHU i32)
    (local $originH f64) (local $originU f64)
    (local $vertexCount i32) (local $mask i32) (local $rightMask i32) (local $canSwar i32)
    (local $p00 i32) (local $p01 i32) (local $p10 i32) (local $p11 i32)
    (local $w00 i64) (local $w01 i64) (local $w10 i64) (local $w11 i64) (local $orSign i64)
    (local $i0 i32) (local $i1 i32) (local $i2 i32) (local $i3 i32)
    (local $i4 i32) (local $i5 i32) (local $i6 i32) (local $i7 i32)
    (local $f0 f32) (local $f1 f32) (local $f2 f32) (local $f3 f32)
    (local $f4 f32) (local $f5 f32) (local $f6 f32) (local $f7 f32) (local $inf f64) (local $ninf f64) (local $one64 i64) (local $msb64 i64) (local $orW i64)
    (local $s0 i32) (local $s1 i32) (local $s2 i32) (local $s3 i32)
    (local $s4 i32) (local $s5 i32) (local $s6 i32) (local $s7 i32)

    (local.set $sliceStride (i32.mul (local.get $size) (local.get $size)))
    (local.set $cellDim (i32.add (i32.div_s (local.get $span) (local.get $step)) (i32.const 1)))
    (local.set $cellSlice (i32.mul (local.get $cellDim) (local.get $cellDim)))
    (memory.fill
      (local.get $cellPtr)
      (i32.const 0xff)
      (i32.shl (i32.mul (local.get $cellDim) (local.get $cellSlice)) (i32.const 2))
    )

    (local.set $inf (f64.const inf))
    (local.set $ninf (f64.neg (local.get $inf)))
    (f64.store (i32.const 128) (local.get $inf))
    (f64.store (i32.const 136) (local.get $inf))
    (f64.store (i32.const 144) (local.get $inf))
    (f64.store (i32.const 152) (local.get $ninf))
    (f64.store (i32.const 160) (local.get $ninf))
    (f64.store (i32.const 168) (local.get $ninf))
    (local.set $one64 (i64.const 0x0101010101010101))
    (local.set $msb64 (i64.const 0x8080808080808080))

    (local.set $baseG (i32.sub (local.get $pad) (local.get $step)))
    (local.set $cellWorldM (f64.mul (local.get $voxelSizeM) (f64.convert_i32_s (local.get $step))))
    (local.set $signF32 (f32.convert_i32_s (local.get $signI32)))
    (local.set $canSwar (i32.eq (local.get $step) (i32.const 1)))

    (block $done_h
      (loop $loop_h
        (br_if $done_h (i32.ge_u (local.get $ch) (local.get $cellDim)))
        (local.set $gh0 (i32.add (local.get $baseG) (i32.mul (local.get $ch) (local.get $step))))
        (local.set $zh0 (i32.mul (local.get $gh0) (local.get $sliceStride)))
        (local.set $zh1 (i32.mul (i32.add (local.get $gh0) (local.get $step)) (local.get $sliceStride)))
        (local.set $cellBaseH (i32.mul (local.get $ch) (local.get $cellSlice)))
        (local.set $originH (f64.mul (f64.convert_i32_s (i32.sub (local.get $gh0) (local.get $pad))) (local.get $voxelSizeM)))

        (local.set $cu (i32.const 0))
        (block $done_u
          (loop $loop_u
            (br_if $done_u (i32.ge_u (local.get $cu) (local.get $cellDim)))
            (local.set $gu0 (i32.add (local.get $baseG) (i32.mul (local.get $cu) (local.get $step))))
            (local.set $yu0 (i32.mul (local.get $gu0) (local.get $size)))
            (local.set $yu1 (i32.mul (i32.add (local.get $gu0) (local.get $step)) (local.get $size)))
            (local.set $row00 (i32.add (local.get $zh0) (local.get $yu0)))
            (local.set $row01 (i32.add (local.get $zh0) (local.get $yu1)))
            (local.set $row10 (i32.add (local.get $zh1) (local.get $yu0)))
            (local.set $row11 (i32.add (local.get $zh1) (local.get $yu1)))
            (local.set $cellBaseHU (i32.add (local.get $cellBaseH) (i32.mul (local.get $cu) (local.get $cellDim))))
            (local.set $originU (f64.mul (f64.convert_i32_s (i32.sub (local.get $gu0) (local.get $pad))) (local.get $voxelSizeM)))

            (local.set $gs0 (local.get $baseG))
            (local.set $cs (i32.const 0))

            (if (local.get $isInt8)
              (then
                (local.set $p00 (i32.add (local.get $sdfPtr) (i32.add (local.get $row00) (local.get $gs0))))
                (local.set $p01 (i32.add (local.get $sdfPtr) (i32.add (local.get $row01) (local.get $gs0))))
                (local.set $p10 (i32.add (local.get $sdfPtr) (i32.add (local.get $row10) (local.get $gs0))))
                (local.set $p11 (i32.add (local.get $sdfPtr) (i32.add (local.get $row11) (local.get $gs0))))
                (local.set $i1 (i32.mul (i32.load8_s (local.get $p00)) (local.get $signI32)))
                (local.set $i3 (i32.mul (i32.load8_s (local.get $p01)) (local.get $signI32)))
                (local.set $i5 (i32.mul (i32.load8_s (local.get $p10)) (local.get $signI32)))
                (local.set $i7 (i32.mul (i32.load8_s (local.get $p11)) (local.get $signI32)))
                (local.set $rightMask
                  (i32.or
                    (i32.or (i32.shl (i32.ge_s (local.get $i1) (i32.const 0)) (i32.const 1))
                            (i32.shl (i32.ge_s (local.get $i3) (i32.const 0)) (i32.const 3)))
                    (i32.or (i32.shl (i32.ge_s (local.get $i5) (i32.const 0)) (i32.const 5))
                            (i32.shl (i32.ge_s (local.get $i7) (i32.const 0)) (i32.const 7)))))

                (block $done_s_i8
                  (loop $loop_s_i8
                    (br_if $done_s_i8 (i32.ge_u (local.get $cs) (local.get $cellDim)))
                    ;; SWAR 7-cell fast-skip when 8 consecutive bytes on all 4 rows share the same sign.
                    (if (i32.and (local.get $canSwar) (i32.le_u (i32.add (local.get $cs) (i32.const 7)) (local.get $cellDim)))
                      (then
                        (local.set $w00 (i64.load align=1 (local.get $p00)))
                        (local.set $w01 (i64.load align=1 (local.get $p01)))
                        (local.set $w10 (i64.load align=1 (local.get $p10)))
                        (local.set $w11 (i64.load align=1 (local.get $p11)))
                        (local.set $orW (i64.or (i64.or (local.get $w00) (local.get $w01)) (i64.or (local.get $w10) (local.get $w11))))
                        (local.set $orSign
                          (i64.and
                            (if (result i64) (i32.gt_s (local.get $signI32) (i32.const 0))
                              (then (local.get $orW))
                              (else
                                (i64.or (local.get $orW)
                                  (i64.or
                                    (i64.or (i64.sub (local.get $w00) (local.get $one64)) (i64.sub (local.get $w01) (local.get $one64)))
                                    (i64.or (i64.sub (local.get $w10) (local.get $one64)) (i64.sub (local.get $w11) (local.get $one64)))))))
                            (local.get $msb64)))
                        (if (i32.or
                              (i64.eqz (local.get $orSign))
                              (i64.eq
                                (i64.and
                                  (i64.and (i64.and (local.get $w00) (local.get $w01)) (i64.and (local.get $w10) (local.get $w11)))
                                  (local.get $msb64))
                                (local.get $msb64)))
                          (then
                            (local.set $p00 (i32.add (local.get $p00) (i32.const 7)))
                            (local.set $p01 (i32.add (local.get $p01) (i32.const 7)))
                            (local.set $p10 (i32.add (local.get $p10) (i32.const 7)))
                            (local.set $p11 (i32.add (local.get $p11) (i32.const 7)))
                            (local.set $gs0 (i32.add (local.get $gs0) (i32.const 7)))
                            (local.set $cs (i32.add (local.get $cs) (i32.const 7)))
                            (local.set $i1 (i32.mul (i32.wrap_i64 (i64.shr_s (local.get $w00) (i64.const 56))) (local.get $signI32)))
                            (local.set $i3 (i32.mul (i32.wrap_i64 (i64.shr_s (local.get $w01) (i64.const 56))) (local.get $signI32)))
                            (local.set $i5 (i32.mul (i32.wrap_i64 (i64.shr_s (local.get $w10) (i64.const 56))) (local.get $signI32)))
                            (local.set $i7 (i32.mul (i32.wrap_i64 (i64.shr_s (local.get $w11) (i64.const 56))) (local.get $signI32)))
                            (local.set $rightMask
                              (select (i32.const 0xaa) (i32.const 0)
                                (i32.xor (i64.eqz (local.get $orSign)) (i32.lt_s (local.get $signI32) (i32.const 0)))))
                            (br $loop_s_i8)
                          )
                        )
                      )
                    )
                    (local.set $gs1 (i32.add (local.get $gs0) (local.get $step)))
                    (local.set $p00 (i32.add (local.get $p00) (local.get $step)))
                    (local.set $p01 (i32.add (local.get $p01) (local.get $step)))
                    (local.set $p10 (i32.add (local.get $p10) (local.get $step)))
                    (local.set $p11 (i32.add (local.get $p11) (local.get $step)))
                    (local.set $i0 (local.get $i1)) (local.set $i2 (local.get $i3))
                    (local.set $i4 (local.get $i5)) (local.set $i6 (local.get $i7))
                    (local.set $mask (i32.shr_u (local.get $rightMask) (i32.const 1)))

                    (local.set $i1 (i32.mul (i32.load8_s (local.get $p00)) (local.get $signI32)))
                    (local.set $i3 (i32.mul (i32.load8_s (local.get $p01)) (local.get $signI32)))
                    (local.set $i5 (i32.mul (i32.load8_s (local.get $p10)) (local.get $signI32)))
                    (local.set $i7 (i32.mul (i32.load8_s (local.get $p11)) (local.get $signI32)))
                    (local.set $rightMask
                      (i32.or
                        (i32.or (i32.shl (i32.ge_s (local.get $i1) (i32.const 0)) (i32.const 1))
                                (i32.shl (i32.ge_s (local.get $i3) (i32.const 0)) (i32.const 3)))
                        (i32.or (i32.shl (i32.ge_s (local.get $i5) (i32.const 0)) (i32.const 5))
                                (i32.shl (i32.ge_s (local.get $i7) (i32.const 0)) (i32.const 7)))))
                    (local.set $mask (i32.or (local.get $mask) (local.get $rightMask)))

                    (if (i32.and (i32.ne (local.get $mask) (i32.const 0)) (i32.ne (local.get $mask) (i32.const 255)))
                      (then
                        (f64.store (i32.const 32) (f64.convert_i32_s (local.get $i0)))
                        (f64.store (i32.const 40) (f64.convert_i32_s (local.get $i1)))
                        (f64.store (i32.const 48) (f64.convert_i32_s (local.get $i2)))
                        (f64.store (i32.const 56) (f64.convert_i32_s (local.get $i3)))
                        (f64.store (i32.const 64) (f64.convert_i32_s (local.get $i4)))
                        (f64.store (i32.const 72) (f64.convert_i32_s (local.get $i5)))
                        (f64.store (i32.const 80) (f64.convert_i32_s (local.get $i6)))
                        (f64.store (i32.const 88) (f64.convert_i32_s (local.get $i7)))
                        (call $emit_cell_vertex
                          (local.get $mask) (local.get $foundationId)
                          (local.get $matPtr) (local.get $row00) (local.get $row01) (local.get $row10) (local.get $row11)
                          (local.get $gs0) (local.get $gs1)
                          (f64.mul (f64.convert_i32_s (i32.sub (local.get $gs0) (local.get $pad))) (local.get $voxelSizeM))
                          (local.get $originU) (local.get $originH) (local.get $cellWorldM)
                          (local.get $posPtr) (local.get $normPtr) (local.get $outMatPtr) (local.get $vertexCount)
                        )
                        (i32.store (i32.add (local.get $cellPtr) (i32.shl (i32.add (local.get $cellBaseHU) (local.get $cs)) (i32.const 2))) (local.get $vertexCount))
                        (local.set $vertexCount (i32.add (local.get $vertexCount) (i32.const 1)))
                      )
                    )
                    (local.set $gs0 (local.get $gs1))
                    (local.set $cs (i32.add (local.get $cs) (i32.const 1)))
                    (br $loop_s_i8)
                  )
                )
              )
              (else
                (local.set $f1 (call $load_f32 (local.get $sdfPtr) (local.get $row00) (local.get $gs0) (local.get $signF32)))
                (local.set $f3 (call $load_f32 (local.get $sdfPtr) (local.get $row01) (local.get $gs0) (local.get $signF32)))
                (local.set $f5 (call $load_f32 (local.get $sdfPtr) (local.get $row10) (local.get $gs0) (local.get $signF32)))
                (local.set $f7 (call $load_f32 (local.get $sdfPtr) (local.get $row11) (local.get $gs0) (local.get $signF32)))
                (local.set $s1 (f32.ge (local.get $f1) (f32.const 0.0)))
                (local.set $s3 (f32.ge (local.get $f3) (f32.const 0.0)))
                (local.set $s5 (f32.ge (local.get $f5) (f32.const 0.0)))
                (local.set $s7 (f32.ge (local.get $f7) (f32.const 0.0)))

                (block $done_s_f32
                  (loop $loop_s_f32
                    (br_if $done_s_f32 (i32.ge_u (local.get $cs) (local.get $cellDim)))
                    (local.set $gs1 (i32.add (local.get $gs0) (local.get $step)))
                    (local.set $f0 (local.get $f1)) (local.set $f2 (local.get $f3))
                    (local.set $f4 (local.get $f5)) (local.set $f6 (local.get $f7))
                    (local.set $s0 (local.get $s1)) (local.set $s2 (local.get $s3))
                    (local.set $s4 (local.get $s5)) (local.set $s6 (local.get $s7))

                    (local.set $f1 (call $load_f32 (local.get $sdfPtr) (local.get $row00) (local.get $gs1) (local.get $signF32)))
                    (local.set $f3 (call $load_f32 (local.get $sdfPtr) (local.get $row01) (local.get $gs1) (local.get $signF32)))
                    (local.set $f5 (call $load_f32 (local.get $sdfPtr) (local.get $row10) (local.get $gs1) (local.get $signF32)))
                    (local.set $f7 (call $load_f32 (local.get $sdfPtr) (local.get $row11) (local.get $gs1) (local.get $signF32)))
                    (local.set $s1 (f32.ge (local.get $f1) (f32.const 0.0)))
                    (local.set $s3 (f32.ge (local.get $f3) (f32.const 0.0)))
                    (local.set $s5 (f32.ge (local.get $f5) (f32.const 0.0)))
                    (local.set $s7 (f32.ge (local.get $f7) (f32.const 0.0)))

                    (local.set $mask
                      (i32.or
                        (i32.or (i32.or (local.get $s0) (i32.shl (local.get $s1) (i32.const 1)))
                                (i32.or (i32.shl (local.get $s2) (i32.const 2)) (i32.shl (local.get $s3) (i32.const 3))))
                        (i32.or (i32.or (i32.shl (local.get $s4) (i32.const 4)) (i32.shl (local.get $s5) (i32.const 5)))
                                (i32.or (i32.shl (local.get $s6) (i32.const 6)) (i32.shl (local.get $s7) (i32.const 7))))))

                    (if (i32.and (i32.ne (local.get $mask) (i32.const 0)) (i32.ne (local.get $mask) (i32.const 255)))
                      (then
                        (f64.store (i32.const 32) (f64.promote_f32 (local.get $f0)))
                        (f64.store (i32.const 40) (f64.promote_f32 (local.get $f1)))
                        (f64.store (i32.const 48) (f64.promote_f32 (local.get $f2)))
                        (f64.store (i32.const 56) (f64.promote_f32 (local.get $f3)))
                        (f64.store (i32.const 64) (f64.promote_f32 (local.get $f4)))
                        (f64.store (i32.const 72) (f64.promote_f32 (local.get $f5)))
                        (f64.store (i32.const 80) (f64.promote_f32 (local.get $f6)))
                        (f64.store (i32.const 88) (f64.promote_f32 (local.get $f7)))
                        (call $emit_cell_vertex
                          (local.get $mask) (local.get $foundationId)
                          (local.get $matPtr) (local.get $row00) (local.get $row01) (local.get $row10) (local.get $row11)
                          (local.get $gs0) (local.get $gs1)
                          (f64.mul (f64.convert_i32_s (i32.sub (local.get $gs0) (local.get $pad))) (local.get $voxelSizeM))
                          (local.get $originU) (local.get $originH) (local.get $cellWorldM)
                          (local.get $posPtr) (local.get $normPtr) (local.get $outMatPtr) (local.get $vertexCount)
                        )
                        (i32.store (i32.add (local.get $cellPtr) (i32.shl (i32.add (local.get $cellBaseHU) (local.get $cs)) (i32.const 2))) (local.get $vertexCount))
                        (local.set $vertexCount (i32.add (local.get $vertexCount) (i32.const 1)))
                      )
                    )
                    (local.set $gs0 (local.get $gs1))
                    (local.set $cs (i32.add (local.get $cs) (i32.const 1)))
                    (br $loop_s_f32)
                  )
                )
              )
            )
            (local.set $cu (i32.add (local.get $cu) (i32.const 1)))
            (br $loop_u)
          )
        )
        (local.set $ch (i32.add (local.get $ch) (i32.const 1)))
        (br $loop_h)
      )
    )
    (local.get $vertexCount)
  )

  (func $dist_sq (param $posPtr i32) (param $a i32) (param $b i32) (result f64)
    (local $pa i32) (local $pb i32)
    (local $dx f64) (local $dy f64) (local $dz f64)
    (local.set $pa (i32.add (local.get $posPtr) (i32.mul (local.get $a) (i32.const 12))))
    (local.set $pb (i32.add (local.get $posPtr) (i32.mul (local.get $b) (i32.const 12))))
    (local.set $dx (f64.sub (f64.promote_f32 (f32.load (local.get $pb))) (f64.promote_f32 (f32.load (local.get $pa)))))
    (local.set $dy (f64.sub (f64.promote_f32 (f32.load offset=4 (local.get $pb))) (f64.promote_f32 (f32.load offset=4 (local.get $pa)))))
    (local.set $dz (f64.sub (f64.promote_f32 (f32.load offset=8 (local.get $pb))) (f64.promote_f32 (f32.load offset=8 (local.get $pa)))))
    (f64.add (f64.add (f64.mul (local.get $dx) (local.get $dx)) (f64.mul (local.get $dy) (local.get $dy))) (f64.mul (local.get $dz) (local.get $dz)))
  )

  (func $push_tri
    (param $posPtr i32) (param $idxPtr i32) (param $out i32)
    (param $i0 i32) (param $i1 i32) (param $i2 i32)
    (result i32)
    (local $p0 i32) (local $p1 i32) (local $p2 i32)
    (local $x0 f64) (local $y0 f64) (local $z0 f64)
    (local $e1x f64) (local $e1y f64) (local $e1z f64)
    (local $e2x f64) (local $e2y f64) (local $e2z f64)
    (local $crx f64) (local $cry f64) (local $crz f64)
    (local $areaSq f64) (local $dst i32)

    (if (i32.or (i32.or (i32.eq (local.get $i0) (local.get $i1)) (i32.eq (local.get $i1) (local.get $i2))) (i32.eq (local.get $i2) (local.get $i0)))
      (then (return (local.get $out)))
    )
    (local.set $p0 (i32.add (local.get $posPtr) (i32.mul (local.get $i0) (i32.const 12))))
    (local.set $p1 (i32.add (local.get $posPtr) (i32.mul (local.get $i1) (i32.const 12))))
    (local.set $p2 (i32.add (local.get $posPtr) (i32.mul (local.get $i2) (i32.const 12))))
    (local.set $x0 (f64.promote_f32 (f32.load (local.get $p0))))
    (local.set $y0 (f64.promote_f32 (f32.load offset=4 (local.get $p0))))
    (local.set $z0 (f64.promote_f32 (f32.load offset=8 (local.get $p0))))
    (local.set $e1x (f64.sub (f64.promote_f32 (f32.load (local.get $p1))) (local.get $x0)))
    (local.set $e1y (f64.sub (f64.promote_f32 (f32.load offset=4 (local.get $p1))) (local.get $y0)))
    (local.set $e1z (f64.sub (f64.promote_f32 (f32.load offset=8 (local.get $p1))) (local.get $z0)))
    (local.set $e2x (f64.sub (f64.promote_f32 (f32.load (local.get $p2))) (local.get $x0)))
    (local.set $e2y (f64.sub (f64.promote_f32 (f32.load offset=4 (local.get $p2))) (local.get $y0)))
    (local.set $e2z (f64.sub (f64.promote_f32 (f32.load offset=8 (local.get $p2))) (local.get $z0)))

    (local.set $crx (f64.sub (f64.mul (local.get $e1y) (local.get $e2z)) (f64.mul (local.get $e1z) (local.get $e2y))))
    (local.set $cry (f64.sub (f64.mul (local.get $e1z) (local.get $e2x)) (f64.mul (local.get $e1x) (local.get $e2z))))
    (local.set $crz (f64.sub (f64.mul (local.get $e1x) (local.get $e2y)) (f64.mul (local.get $e1y) (local.get $e2x))))
    (local.set $areaSq
      (f64.add (f64.add (f64.mul (local.get $crx) (local.get $crx)) (f64.mul (local.get $cry) (local.get $cry))) (f64.mul (local.get $crz) (local.get $crz))))

    (if (i32.or (f64.ne (f64.sub (local.get $areaSq) (local.get $areaSq)) (f64.const 0.0)) (f64.le (local.get $areaSq) (f64.const 1e-18)))
      (then (return (local.get $out)))
    )
    (local.set $dst (i32.add (local.get $idxPtr) (i32.shl (local.get $out) (i32.const 2))))
    (i32.store (local.get $dst) (local.get $i0))
    (i32.store offset=4 (local.get $dst) (local.get $i1))
    (i32.store offset=8 (local.get $dst) (local.get $i2))
    (i32.add (local.get $out) (i32.const 3))
  )

  (func $emit_quad
    (param $posPtr i32) (param $idxPtr i32) (param $indexCount i32) (param $maxIndices i32)
    (param $a i32) (param $b i32) (param $c i32) (param $d i32) (param $flip i32)
    (result i32)
    (local $q1 i32) (local $q3 i32) (local $out i32)

    (if (i32.lt_s (i32.or (i32.or (local.get $a) (local.get $b)) (i32.or (local.get $c) (local.get $d))) (i32.const 0))
      (then (return (local.get $indexCount)))
    )
    (local.set $q1 (select (local.get $d) (local.get $b) (local.get $flip)))
    (local.set $q3 (select (local.get $b) (local.get $d) (local.get $flip)))
    (if (i32.or (i32.eq (local.get $a) (local.get $c)) (i32.eq (local.get $q1) (local.get $q3)))
      (then (return (local.get $indexCount)))
    )
    (if (i32.gt_u (i32.add (local.get $indexCount) (i32.const 6)) (local.get $maxIndices))
      (then (return (i32.const -1)))
    )

    (local.set $out (local.get $indexCount))
    (if (f64.le (call $dist_sq (local.get $posPtr) (local.get $a) (local.get $c))
                (call $dist_sq (local.get $posPtr) (local.get $q1) (local.get $q3)))
      (then
        (local.set $out (call $push_tri (local.get $posPtr) (local.get $idxPtr) (local.get $out) (local.get $a) (local.get $q1) (local.get $c)))
        (local.set $out (call $push_tri (local.get $posPtr) (local.get $idxPtr) (local.get $out) (local.get $a) (local.get $c) (local.get $q3)))
      )
      (else
        (local.set $out (call $push_tri (local.get $posPtr) (local.get $idxPtr) (local.get $out) (local.get $a) (local.get $q1) (local.get $q3)))
        (local.set $out (call $push_tri (local.get $posPtr) (local.get $idxPtr) (local.get $out) (local.get $q1) (local.get $c) (local.get $q3)))
      )
    )
    (local.get $out)
  )

  ;; Pass 2: emit oriented quads across the owned half-open edge lattice `[pad, pad + span)`.
  ;; Returns indexCount, or -1 if `maxIndices` would be exceeded.
  (func $pass2 (export "pass2")
    (param $sdfPtr i32) (param $cellPtr i32) (param $posPtr i32) (param $idxPtr i32) (param $maxIndices i32)
    (param $size i32) (param $pad i32) (param $span i32) (param $step i32) (param $isInt8 i32) (param $signI32 i32)
    (result i32)
    (local $spanCells i32) (local $cellDim i32) (local $cellSlice i32)
    (local $sliceStride i32) (local $baseG i32) (local $signF32 f32)
    (local $ch i32) (local $cu i32) (local $cs i32) (local $csB i32) (local $csmB i32)
    (local $gh i32) (local $gu i32) (local $gs i32) (local $gsp i32)
    (local $zh i32) (local $zhp i32) (local $yu i32) (local $yup i32)
    (local $row00 i32) (local $row01 i32) (local $row10 i32)
    (local $cH i32) (local $cHm i32) (local $cU i32) (local $cUm i32)
    (local $cHmUm i32) (local $cHmU i32) (local $cHUm i32) (local $cHU i32)
    (local $cPtr i32) (local $cOrigin i32) (local $vC i32) (local $flip i32) (local $indexCount i32)

    (local.set $spanCells (i32.div_s (local.get $span) (local.get $step)))
    (local.set $cellDim (i32.add (local.get $spanCells) (i32.const 1)))
    (local.set $cellSlice (i32.mul (local.get $cellDim) (local.get $cellDim)))
    (local.set $sliceStride (i32.mul (local.get $size) (local.get $size)))
    (local.set $baseG (i32.sub (local.get $pad) (local.get $step)))
    (local.set $signF32 (f32.convert_i32_s (local.get $signI32)))

    (local.set $ch (i32.const 1))
    (block $done_h
      (loop $loop_h
        (br_if $done_h (i32.gt_s (local.get $ch) (local.get $spanCells)))
        (local.set $gh (i32.add (local.get $baseG) (i32.mul (local.get $ch) (local.get $step))))
        (local.set $zh (i32.mul (local.get $gh) (local.get $sliceStride)))
        (local.set $zhp (i32.mul (i32.add (local.get $gh) (local.get $step)) (local.get $sliceStride)))
        (local.set $cH (i32.mul (local.get $ch) (local.get $cellSlice)))
        (local.set $cHm (i32.sub (local.get $cH) (local.get $cellSlice)))

        (local.set $cu (i32.const 1))
        (block $done_u
          (loop $loop_u
            (br_if $done_u (i32.gt_s (local.get $cu) (local.get $spanCells)))
            (local.set $gu (i32.add (local.get $baseG) (i32.mul (local.get $cu) (local.get $step))))
            (local.set $yu (i32.mul (local.get $gu) (local.get $size)))
            (local.set $yup (i32.mul (i32.add (local.get $gu) (local.get $step)) (local.get $size)))
            (local.set $row00 (i32.add (local.get $zh) (local.get $yu)))
            (local.set $row01 (i32.add (local.get $zh) (local.get $yup)))
            (local.set $row10 (i32.add (local.get $zhp) (local.get $yu)))

            (local.set $cU (i32.mul (local.get $cu) (local.get $cellDim)))
            (local.set $cUm (i32.sub (local.get $cU) (local.get $cellDim)))
            (local.set $cHmUm (i32.add (local.get $cellPtr) (i32.shl (i32.add (local.get $cHm) (local.get $cUm)) (i32.const 2))))
            (local.set $cHmU (i32.add (local.get $cellPtr) (i32.shl (i32.add (local.get $cHm) (local.get $cU)) (i32.const 2))))
            (local.set $cHUm (i32.add (local.get $cellPtr) (i32.shl (i32.add (local.get $cH) (local.get $cUm)) (i32.const 2))))
            (local.set $cHU (i32.add (local.get $cellPtr) (i32.shl (i32.add (local.get $cH) (local.get $cU)) (i32.const 2))))

            (local.set $gs (local.get $pad))
            (local.set $cs (i32.const 1))
            (local.set $cPtr (i32.add (local.get $cHU) (i32.const 4)))
            (block $done_s
              (loop $loop_s
                (br_if $done_s (i32.gt_s (local.get $cs) (local.get $spanCells)))
                (local.set $vC (i32.load (local.get $cPtr)))
                (local.set $cPtr (i32.add (local.get $cPtr) (i32.const 4)))
                ;; All three edges (+s, +u, +h) belong to cell (cs, cu, ch); skip immediately if empty.
                (if (i32.ge_s (local.get $vC) (i32.const 0))
                  (then
                    (local.set $gsp (i32.add (local.get $gs) (local.get $step)))
                    (local.set $csB (i32.shl (local.get $cs) (i32.const 2)))
                    (local.set $csmB (i32.sub (local.get $csB) (i32.const 4)))
                    (local.set $cOrigin
                      (call $is_solid (local.get $sdfPtr) (i32.add (local.get $row00) (local.get $gs)) (local.get $isInt8) (local.get $signI32) (local.get $signF32))
                    )
                    (local.set $flip (i32.eqz (local.get $cOrigin)))

                    ;; +s edge
                    (if (i32.ne (local.get $cOrigin)
                          (call $is_solid (local.get $sdfPtr) (i32.add (local.get $row00) (local.get $gsp)) (local.get $isInt8) (local.get $signI32) (local.get $signF32)))
                      (then
                        (local.set $indexCount
                          (call $emit_quad
                            (local.get $posPtr) (local.get $idxPtr) (local.get $indexCount) (local.get $maxIndices)
                            (i32.load (i32.add (local.get $cHmUm) (local.get $csB)))
                            (i32.load (i32.add (local.get $cHmU) (local.get $csB)))
                            (local.get $vC)
                            (i32.load (i32.add (local.get $cHUm) (local.get $csB)))
                            (local.get $flip)
                          )
                        )
                        (if (i32.lt_s (local.get $indexCount) (i32.const 0)) (then (return (i32.const -1))))
                      )
                    )

                    ;; +u edge
                    (if (i32.ne (local.get $cOrigin)
                          (call $is_solid (local.get $sdfPtr) (i32.add (local.get $row01) (local.get $gs)) (local.get $isInt8) (local.get $signI32) (local.get $signF32)))
                      (then
                        (local.set $indexCount
                          (call $emit_quad
                            (local.get $posPtr) (local.get $idxPtr) (local.get $indexCount) (local.get $maxIndices)
                            (i32.load (i32.add (local.get $cHmU) (local.get $csmB)))
                            (i32.load (i32.add (local.get $cHU) (local.get $csmB)))
                            (local.get $vC)
                            (i32.load (i32.add (local.get $cHmU) (local.get $csB)))
                            (local.get $flip)
                          )
                        )
                        (if (i32.lt_s (local.get $indexCount) (i32.const 0)) (then (return (i32.const -1))))
                      )
                    )

                    ;; +h edge
                    (if (i32.ne (local.get $cOrigin)
                          (call $is_solid (local.get $sdfPtr) (i32.add (local.get $row10) (local.get $gs)) (local.get $isInt8) (local.get $signI32) (local.get $signF32)))
                      (then
                        (local.set $indexCount
                          (call $emit_quad
                            (local.get $posPtr) (local.get $idxPtr) (local.get $indexCount) (local.get $maxIndices)
                            (i32.load (i32.add (local.get $cHUm) (local.get $csmB)))
                            (i32.load (i32.add (local.get $cHUm) (local.get $csB)))
                            (local.get $vC)
                            (i32.load (i32.add (local.get $cHU) (local.get $csmB)))
                            (local.get $flip)
                          )
                        )
                        (if (i32.lt_s (local.get $indexCount) (i32.const 0)) (then (return (i32.const -1))))
                      )
                    )
                  )
                )

                (local.set $gs (i32.add (local.get $gs) (local.get $step)))
                (local.set $cs (i32.add (local.get $cs) (i32.const 1)))
                (br $loop_s)
              )
            )
            (local.set $cu (i32.add (local.get $cu) (i32.const 1)))
            (br $loop_u)
          )
        )
        (local.set $ch (i32.add (local.get $ch) (i32.const 1)))
        (br $loop_h)
      )
    )
    (local.get $indexCount)
  )
)
