;; Hand-written WebAssembly kernel for packages/render/src/sky-delighters/{bounds.ts,schedule.ts}.
;; Zero imports, fixed 1-page static linear memory (65,536 bytes, zero memory.grow), <= 4,096 bytes
;; so `new WebAssembly.Module(bytes)` compiles synchronously on browser main threads, Workers, & Node.
;;
;; Static linear memory layout (1 page = 65,536 B):
;;   0x0000 .. 0x0067 (  104 B): BASIS_F64           (13 x f64: fx,fy,fz,rx,ry,ux,uy,uz,fa,f,diagHalfRad,padX,padY)
;;   0x00A0 .. 0x0107 (  104 B): CORONA_OUT_F64      (13 x f64: strength,diamondFlare,r,g,b,edgeSign,starXYZ,starAlpha,diamondXYZ)
;;   0x0120 .. 0x01DF (  192 B): SISTER_RINGS_F64    ( 2 x 12 x f64)
;;   0x0200 .. 0x039F (  416 B): METEORS_F64         ( 4 x 13 x f64)
;;   0x0400 .. 0x047F (  128 B): STORMS_F64          ( 2 x  8 x f64)
;;   0x0500 .. 0x84FF (32768 B): BATCH_CONES_IN_F64  (1024 x 4 x f64: dirX,dirY,dirZ,halfAngleRad)
;;   0x8500 .. 0xC4FF (16384 B): BATCH_CONES_OUT_F32 (1024 x 4 x f32: cMinX,cMinY,cMaxX,cMaxY)
;;   0xC500 .. 0xC8FF ( 1024 B): BATCH_CONES_MASK_U8 (1024 x u8: 0 | 1)
;;   Batch schedule sweeps reuse 0x0500..0xDDFF (disjoint from single-call regions):
;;     0x0500 .. 0xD4FF (53248 B): BATCH_METEORS_OUT_F64 (up to 128 x 4 x 13 x f64)
;;                              OR BATCH_STORMS_OUT_F64  (up to 256 x 2 x  8 x f64 = 32768 B)
;;     0xD500 .. 0xDCFF ( 2048 B): BATCH_TIMES_IN_F64    (up to 256 x f64)
;;     0xDD00 .. 0xDDFF (  256 B): BATCH_COUNTS_OUT_U8   (up to 256 x u8)
(module
  (memory (export "mem") 1 1)

  (global $Z f64 (f64.const 0))
  (global $ONE f64 (f64.const 1))
  (global $NEG1 f64 (f64.const -1))
  (global $HALF f64 (f64.const 0.5))
  (global $PI f64 (f64.const 3.141592653589793))
  (global $TWO_PI f64 (f64.const 6.283185307179586))
  (global $INF f64 (f64.const inf))
  (global $TMP0 (mut f64) (f64.const 0))
  (global $TMP1 (mut f64) (f64.const 0))
  (global $TMP2 (mut f64) (f64.const 0))
  (global $HS (mut i32) (i32.const 0))
  (global $HA (mut i32) (i32.const 0))
  (global $HB (mut i32) (i32.const 0))

  ;; ---------------- Scalar & math helpers ----------------

  (func $is_fin (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (global.get $INF)))

  (func $gt_fin (param $x f64) (param $lo f64) (result i32)
    (i32.and (f64.gt (local.get $x) (local.get $lo)) (f64.lt (local.get $x) (global.get $INF))))

  (func $c (param $n i32) (result f64)
    (f64.div (f64.convert_i32_s (local.get $n)) (f64.convert_i32_s (i32.const 100))))

  (func $m (param $n i32) (result f64)
    (f64.div (f64.convert_i32_s (local.get $n)) (f64.convert_i32_s (i32.const 1000))))

  (func $clamp01 (param $x f64) (result f64)
    (f64.min (global.get $ONE) (f64.max (global.get $Z) (local.get $x))))

  (func $ss_m (param $e0 i32) (param $e1 i32) (param $x f64) (result f64)
    (local $a f64) (local $t f64)
    (local.set $t
      (call $clamp01
        (f64.div
          (f64.sub (local.get $x) (local.tee $a (call $m (local.get $e0))))
          (f64.sub (call $m (local.get $e1)) (local.get $a)))))
    (f64.mul
      (f64.mul (local.get $t) (local.get $t))
      (f64.sub (f64.convert_i32_s (i32.const 3)) (f64.mul (f64.convert_i32_s (i32.const 2)) (local.get $t)))))

  (func $hypot3 (param $x f64) (param $y f64) (param $z f64) (result f64)
    (local $ax f64) (local $ay f64) (local $az f64) (local $mx f64) (local $inv f64)
    (if
      (f64.eq
        (local.tee $mx
          (f64.max (local.tee $ax (f64.abs (local.get $x)))
            (f64.max (local.tee $ay (f64.abs (local.get $y))) (local.tee $az (f64.abs (local.get $z))))))
        (global.get $Z))
      (then (return (global.get $Z))))
    (if (i32.eqz (call $is_fin (local.get $mx))) (then (return (local.get $mx))))
    (local.set $ax (f64.mul (local.get $ax) (local.tee $inv (f64.div (global.get $ONE) (local.get $mx)))))
    (local.set $ay (f64.mul (local.get $ay) (local.get $inv)))
    (local.set $az (f64.mul (local.get $az) (local.get $inv)))
    (f64.mul (local.get $mx)
      (f64.sqrt
        (f64.add
          (f64.add (f64.mul (local.get $ax) (local.get $ax)) (f64.mul (local.get $ay) (local.get $ay)))
          (f64.mul (local.get $az) (local.get $az))))))

  ;; Normalizes (x,y,z) into ($TMP0,$TMP1,$TMP2) if finite and len > eps. Returns 1 on success, 0 else.
  (func $norm3 (param $x f64) (param $y f64) (param $z f64) (param $eps f64) (result i32)
    (local $len f64)
    (if
      (i32.and (call $is_fin (local.get $x)) (i32.and (call $is_fin (local.get $y)) (call $is_fin (local.get $z))))
      (then
        (if (call $gt_fin (local.tee $len (call $hypot3 (local.get $x) (local.get $y) (local.get $z))) (local.get $eps))
          (then
            (global.set $TMP0 (f64.div (local.get $x) (local.get $len)))
            (global.set $TMP1 (f64.div (local.get $y) (local.get $len)))
            (global.set $TMP2 (f64.div (local.get $z) (local.get $len)))
            (return (i32.const 1))))))
    (i32.const 0))

  ;; Projects r=(rx,ry,rz) orthogonal to unit s=($TMP0,$TMP1,$TMP2) and normalizes (> 1e-4) into ($TMP0..2).
  (func $ortho_norm (param $rx f64) (param $ry f64) (param $rz f64) (result i32)
    (local $p f64)
    (local.set $p
      (f64.add
        (f64.add (f64.mul (local.get $rx) (global.get $TMP0)) (f64.mul (local.get $ry) (global.get $TMP1)))
        (f64.mul (local.get $rz) (global.get $TMP2))))
    (call $norm3
      (f64.sub (local.get $rx) (f64.mul (local.get $p) (global.get $TMP0)))
      (f64.sub (local.get $ry) (f64.mul (local.get $p) (global.get $TMP1)))
      (f64.sub (local.get $rz) (f64.mul (local.get $p) (global.get $TMP2)))
      (f64.const 1e-4)))

  (func $st_tmp3 (param $p i32)
    (f64.store (local.get $p) (global.get $TMP0))
    (f64.store offset=8 (local.get $p) (global.get $TMP1))
    (f64.store offset=16 (local.get $p) (global.get $TMP2)))

  (func $dot_b (param $off i32) (result f64)
    (f64.add
      (f64.add
        (f64.mul (global.get $TMP0) (f64.load (local.get $off)))
        (f64.mul (global.get $TMP1) (f64.load offset=8 (local.get $off))))
      (f64.mul (global.get $TMP2) (f64.load offset=16 (local.get $off)))))

  (func $zero_slots (param $base i32) (param $stride i32) (param $n i32)
    (local $i i32)
    (block $d (loop $l
      (br_if $d (i32.ge_s (local.get $i) (local.get $n)))
      (f64.store (i32.add (local.get $base) (i32.mul (local.get $i) (local.get $stride))) (global.get $Z))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br $l))))

  (func $floor_mod_1 (param $a f64) (result f64)
    (local $r f64) (local $w f64)
    (if (f64.eq (local.tee $r (f64.sub (local.get $a) (f64.trunc (local.get $a)))) (global.get $Z))
      (then (return (global.get $Z))))
    (if (f64.lt (local.get $r) (global.get $Z))
      (then
        (return (select (global.get $Z) (local.tee $w (f64.add (local.get $r) (global.get $ONE))) (f64.ge (local.get $w) (global.get $ONE))))))
    (local.get $r))

  ;; 3-stage Cody-Waite + zero-table 8-term Taylor recurrence (<= 2 ULP for |x| <= 1e6, -0 safe).
  (func $trig (param $x f64) (param $q_off i32) (result f64)
    (local $kf f64) (local $r f64) (local $z f64) (local $term f64) (local $sum f64)
    (local $q i32) (local $is_cos i32) (local $k i32)
    (if (f64.eq (local.get $x) (global.get $Z))
      (then (return (select (global.get $ONE) (local.get $x) (local.get $q_off)))))
    (if (i32.eqz (f64.lt (f64.abs (local.get $x)) (f64.const 1e7)))
      (then (return (f64.sub (global.get $INF) (global.get $INF)))))
    (local.set $kf (f64.nearest (f64.mul (local.get $x) (f64.div (f64.convert_i32_s (i32.const 2)) (global.get $PI)))))
    (local.set $r
      (f64.sub
        (f64.sub
          (f64.sub (local.get $x) (f64.mul (local.get $kf) (f64.const 1.5707963109016418)))
          (f64.mul (local.get $kf) (f64.const 1.5893254712295857e-8)))
        (f64.mul (local.get $kf) (f64.const 6.123233932053594e-17))))
    (local.set $z (f64.mul (local.get $r) (local.get $r)))
    (local.set $is_cos (i32.and (local.tee $q (i32.and (i32.add (i32.trunc_f64_s (local.get $kf)) (local.get $q_off)) (i32.const 3))) (i32.const 1)))
    (local.set $sum (local.tee $term (select (global.get $ONE) (local.get $r) (local.get $is_cos))))
    (local.set $k (select (i32.const 1) (i32.const 2) (local.get $is_cos)))
    (block $done
      (loop $lp
        (br_if $done (i32.gt_s (local.get $k) (i32.const 16)))
        (local.set $sum
          (f64.add (local.get $sum)
            (local.tee $term
              (f64.div
                (f64.mul (f64.neg (local.get $term)) (local.get $z))
                (f64.convert_i32_s (i32.mul (local.get $k) (i32.add (local.get $k) (i32.const 1))))))))
        (local.set $k (i32.add (local.get $k) (i32.const 2)))
        (br $lp)))
    (select (f64.neg (local.get $sum)) (local.get $sum) (i32.and (local.get $q) (i32.const 2))))

  (func $sph (param $az f64) (param $lat f64)
    (local $cl f64)
    (global.set $TMP0 (f64.mul (local.tee $cl (call $trig (local.get $lat) (i32.const 1))) (call $trig (local.get $az) (i32.const 1))))
    (global.set $TMP1 (f64.mul (local.get $cl) (call $trig (local.get $az) (i32.const 0))))
    (global.set $TMP2 (call $trig (local.get $lat) (i32.const 0))))

  ;; Zero-table atan(x) for x >= 0 (<= 1 ULP).
  (func $atan_pos (param $x f64) (result f64)
    (local $inv i32) (local $k i32)
    (local $off f64) (local $z f64) (local $p f64) (local $s f64) (local $r f64) (local $s3 f64)
    (if (f64.gt (local.get $x) (global.get $ONE))
      (then
        (local.set $x (f64.div (global.get $ONE) (local.get $x)))
        (local.set $inv (i32.const 1))))
    (if (f64.gt (local.get $x) (f64.sub (f64.convert_i32_s (i32.const 2)) (local.tee $s3 (f64.sqrt (f64.convert_i32_s (i32.const 3))))))
      (then
        (local.set $x
          (f64.div
            (f64.sub (f64.mul (local.get $x) (local.get $s3)) (global.get $ONE))
            (f64.add (local.get $s3) (local.get $x))))
        (local.set $off (f64.div (global.get $PI) (f64.convert_i32_s (i32.const 6))))))
    (local.set $z (f64.mul (local.get $x) (local.get $x)))
    (local.set $s (global.get $ONE))
    (local.set $k (i32.const 25))
    (block $done
      (loop $lp
        (br_if $done (i32.lt_s (local.get $k) (i32.const 3)))
        (local.set $p (f64.add (f64.div (local.get $s) (f64.convert_i32_s (local.get $k))) (f64.mul (local.get $z) (local.get $p))))
        (local.set $s (f64.neg (local.get $s)))
        (local.set $k (i32.sub (local.get $k) (i32.const 2)))
        (br $lp)))
    (local.set $r (f64.add (local.get $off) (f64.add (local.get $x) (f64.mul (f64.mul (local.get $x) (local.get $z)) (local.get $p)))))
    (select (f64.sub (f64.mul (global.get $PI) (global.get $HALF)) (local.get $r)) (local.get $r) (local.get $inv)))

  ;; ---------------- Deterministic PRNG ----------------

  (func $mix32 (export "mix") (param $x i32) (result i32)
    (local $h i32)
    (local.set $h (i32.mul (i32.xor (local.get $x) (i32.shr_u (local.get $x) (i32.const 16))) (i32.const 0x85ebca6b)))
    (local.set $h (i32.mul (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 13))) (i32.const 0xc2b2ae35)))
    (i32.xor (local.get $h) (i32.shr_u (local.get $h) (i32.const 16))))

  (func $hash_f64 (param $s32 i32) (param $a i32) (param $b i32) (result f64)
    (f64.mul
      (f64.convert_i32_u
        (call $mix32
          (i32.xor
            (i32.xor (local.get $s32) (i32.mul (local.get $a) (i32.const 374761393)))
            (i32.mul (local.get $b) (i32.const 668265263)))))
      (f64.const 2.3283064365386963e-10)))

  (func $hf_n (result f64)
    (local $b i32)
    (global.set $HB (i32.add (local.tee $b (global.get $HB)) (i32.const 1)))
    (call $hash_f64 (global.get $HS) (global.get $HA) (local.get $b)))

  (func $hc_n (param $lo i32) (param $sp i32) (result f64)
    (f64.add (call $c (local.get $lo)) (f64.mul (call $c (local.get $sp)) (call $hf_n))))

  (func $slot_phase (param $slot_key i32) (param $base_c i32) (param $jit_c i32) (param $time_s f64) (result i32)
    (local $period f64) (local $shifted f64) (local $cycle_f f64)
    (global.set $HA (local.get $slot_key))
    (global.set $HB (i32.const 1))
    (local.set $shifted (f64.add (local.get $time_s) (f64.mul (local.tee $period (call $hc_n (local.get $base_c) (local.get $jit_c))) (call $hf_n))))
    (if (i32.eqz (f64.lt (f64.abs (local.tee $cycle_f (f64.floor (f64.div (local.get $shifted) (local.get $period))))) (f64.convert_i32_s (i32.const 2147483000))))
      (then (return (i32.const 0))))
    (global.set $HA (i32.trunc_f64_s (local.get $cycle_f)))
    (global.set $TMP0 (f64.sub (local.get $shifted) (f64.mul (local.get $cycle_f) (local.get $period))))
    (i32.const 1))

  ;; Returns night * sin(PI * local_t / dur)^2 if local_t in [0, dur), else 0. Leaves u in $TMP0.
  (func $pulse (param $local_t f64) (param $dur f64) (param $night f64) (result f64)
    (local $s f64)
    (if (i32.eqz (i32.and (f64.ge (local.get $local_t) (global.get $Z)) (f64.lt (local.get $local_t) (local.get $dur))))
      (then (return (global.get $Z))))
    (global.set $TMP0 (f64.div (local.get $local_t) (local.get $dur)))
    (local.set $s (call $trig (f64.mul (global.get $PI) (global.get $TMP0)) (i32.const 0)))
    (f64.mul (local.get $night) (f64.mul (local.get $s) (local.get $s))))

  ;; ---------------- bounds.ts exports ----------------

  (func (export "fb")
    (param $yaw f64) (param $pitch f64) (param $fov f64) (param $width f64) (param $height f64)
    (result i32)
    (local $half f64) (local $cy f64) (local $sy f64) (local $cp f64) (local $sp f64)
    (local $f f64) (local $fa f64) (local $c01 f64)
    (if
      (i32.eqz
        (i32.and
          (i32.and (call $is_fin (local.get $yaw)) (call $is_fin (local.get $pitch)))
          (i32.and (call $gt_fin (local.get $width) (global.get $Z)) (call $gt_fin (local.get $height) (global.get $Z)))))
      (then (return (i32.const 0))))
    (local.set $c01 (call $c (i32.const 1)))
    (local.set $half
      (f64.mul
        (select
          (f64.min (f64.sub (global.get $PI) (local.get $c01)) (f64.max (local.get $c01) (local.get $fov)))
          (call $c (i32.const 120))
          (i32.and (f64.gt (local.get $fov) (global.get $Z)) (f64.lt (local.get $fov) (global.get $PI))))
        (global.get $HALF)))
    (f64.store offset=0 (i32.const 0)
      (f64.mul (local.tee $cp (call $trig (local.get $pitch) (i32.const 1))) (local.tee $cy (call $trig (local.get $yaw) (i32.const 1)))))
    (f64.store offset=8 (i32.const 0) (f64.mul (local.get $cp) (local.tee $sy (call $trig (local.get $yaw) (i32.const 0)))))
    (f64.store offset=16 (i32.const 0) (local.tee $sp (call $trig (local.get $pitch) (i32.const 0))))
    (f64.store offset=24 (i32.const 0) (f64.neg (local.get $sy)))
    (f64.store offset=32 (i32.const 0) (local.get $cy))
    (f64.store offset=40 (i32.const 0) (f64.mul (f64.neg (local.get $sp)) (local.get $cy)))
    (f64.store offset=48 (i32.const 0) (f64.mul (f64.neg (local.get $sp)) (local.get $sy)))
    (f64.store offset=56 (i32.const 0) (local.get $cp))
    (f64.store offset=72 (i32.const 0) (local.tee $f (f64.div (call $trig (local.get $half) (i32.const 1)) (call $trig (local.get $half) (i32.const 0)))))
    (f64.store offset=64 (i32.const 0) (local.tee $fa (f64.div (local.get $f) (f64.div (local.get $width) (local.get $height)))))
    (f64.store offset=80 (i32.const 0)
      (call $atan_pos (call $hypot3 (f64.div (global.get $ONE) (local.get $fa)) (f64.div (global.get $ONE) (local.get $f)) (global.get $Z))))
    (f64.store offset=88 (i32.const 0) (f64.max (local.get $c01) (f64.div (f64.convert_i32_s (i32.const 4)) (local.get $width))))
    (f64.store offset=96 (i32.const 0) (f64.max (local.get $c01) (f64.div (f64.convert_i32_s (i32.const 4)) (local.get $height))))
    (i32.const 1))

  (func $write_full_ndc (param $out_ptr i32)
    (f32.store (local.get $out_ptr) (f32.const -1))
    (f32.store offset=4 (local.get $out_ptr) (f32.const -1))
    (f32.store offset=8 (local.get $out_ptr) (f32.const 1))
    (f32.store offset=12 (local.get $out_ptr) (f32.const 1)))

  (func $cone_axis
    (param $v f64) (param $vz f64) (param $off i32) (param $sin_a f64) (param $sin_a2 f64) (param $denom f64)
    (local $sq f64) (local $disc f64) (local $mid f64) (local $lo f64) (local $hi f64) (local $sc f64) (local $pad f64)
    (local.set $lo (global.get $NEG1))
    (local.set $hi (global.get $ONE))
    (if (f64.gt (local.tee $sq (f64.add (f64.mul (local.get $v) (local.get $v)) (f64.mul (local.get $vz) (local.get $vz)))) (f64.add (local.get $sin_a2) (f64.const 1e-6)))
      (then
        (local.set $sc (f64.load (local.get $off)))
        (local.set $disc (f64.mul (local.get $sin_a) (f64.sqrt (f64.sub (local.get $sq) (local.get $sin_a2)))))
        (local.set $mid (f64.mul (local.get $v) (local.get $vz)))
        (local.set $lo (f64.mul (local.get $sc) (f64.div (f64.sub (local.get $mid) (local.get $disc)) (local.get $denom))))
        (local.set $hi (f64.mul (local.get $sc) (f64.div (f64.add (local.get $mid) (local.get $disc)) (local.get $denom))))))
    (local.set $pad (f64.load offset=24 (local.get $off)))
    (global.set $TMP0 (f64.max (global.get $NEG1) (f64.sub (local.get $lo) (local.get $pad))))
    (global.set $TMP1 (f64.min (global.get $ONE) (f64.add (local.get $hi) (local.get $pad)))))

  ;; Projects 1..1024 cones from 0x0500 (32 B/cone) -> 0x8500 (16 B/cone) + mask at 0xC500.
  (func (export "pcb") (param $count i32) (param $basis_valid i32) (result i32)
    (local $i i32) (local $in_ptr i32) (local $out_ptr i32) (local $vis i32) (local $acc i32)
    (local $half_angle f64) (local $vx f64) (local $vy f64) (local $vz f64)
    (local $alpha f64) (local $sin_a f64) (local $sin_a2 f64) (local $denom f64)
    (local $c_min_x f64) (local $c_max_x f64) (local $half_pi f64)
    (if (i32.gt_s (local.get $count) (i32.const 1024)) (then (local.set $count (i32.const 1024))))
    (local.set $in_ptr (i32.const 1280))
    (local.set $out_ptr (i32.const 34048))
    (local.set $half_pi (f64.mul (global.get $PI) (global.get $HALF)))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (local.set $vis (i32.const 0))
        (block $next
          (br_if $next (i32.eqz (call $gt_fin (local.tee $half_angle (f64.load offset=24 (local.get $in_ptr))) (global.get $Z))))
          (br_if $next
            (i32.eqz
              (call $norm3
                (f64.load (local.get $in_ptr))
                (f64.load offset=8 (local.get $in_ptr))
                (f64.load offset=16 (local.get $in_ptr))
                (f64.const 1e-6))))
          (if (i32.eqz (local.get $basis_valid))
            (then
              (call $write_full_ndc (local.get $out_ptr))
              (local.set $vis (i32.const 1))
              (br $next)))
          (local.set $vx (f64.add (f64.mul (global.get $TMP0) (f64.load offset=24 (i32.const 0))) (f64.mul (global.get $TMP1) (f64.load offset=32 (i32.const 0)))))
          (local.set $vy (call $dot_b (i32.const 40)))
          (local.set $vz (call $dot_b (i32.const 0)))
          (if (f64.ge (local.tee $alpha (f64.min (global.get $PI) (f64.add (local.get $half_angle) (call $m (i32.const 5))))) (local.get $half_pi))
            (then
              (call $write_full_ndc (local.get $out_ptr))
              (local.set $vis (i32.const 1))
              (br $next)))
          (br_if $next
            (f64.lt (local.get $vz)
              (call $trig (f64.min (global.get $PI) (f64.add (f64.add (local.get $alpha) (f64.load offset=80 (i32.const 0))) (call $c (i32.const 2)))) (i32.const 1))))
          (if (f64.le (local.get $vz) (f64.add (local.tee $sin_a (call $trig (local.get $alpha) (i32.const 0))) (call $m (i32.const 1))))
            (then
              (call $write_full_ndc (local.get $out_ptr))
              (local.set $vis (i32.const 1))
              (br $next)))
          (local.set $denom (f64.sub (f64.mul (local.get $vz) (local.get $vz)) (local.tee $sin_a2 (f64.mul (local.get $sin_a) (local.get $sin_a)))))
          (call $cone_axis (local.get $vx) (local.get $vz) (i32.const 64) (local.get $sin_a) (local.get $sin_a2) (local.get $denom))
          (br_if $next (f64.ge (local.tee $c_min_x (global.get $TMP0)) (local.tee $c_max_x (global.get $TMP1))))
          (call $cone_axis (local.get $vy) (local.get $vz) (i32.const 72) (local.get $sin_a) (local.get $sin_a2) (local.get $denom))
          (br_if $next (f64.ge (global.get $TMP0) (global.get $TMP1)))
          (f32.store (local.get $out_ptr) (f32.demote_f64 (local.get $c_min_x)))
          (f32.store offset=4 (local.get $out_ptr) (f32.demote_f64 (global.get $TMP0)))
          (f32.store offset=8 (local.get $out_ptr) (f32.demote_f64 (local.get $c_max_x)))
          (f32.store offset=12 (local.get $out_ptr) (f32.demote_f64 (global.get $TMP1)))
          (local.set $vis (i32.const 1)))
        (i32.store8 (i32.add (i32.const 50432) (local.get $i)) (local.get $vis))
        (local.set $acc (i32.add (local.get $acc) (local.get $vis)))
        (local.set $in_ptr (i32.add (local.get $in_ptr) (i32.const 32)))
        (local.set $out_ptr (i32.add (local.get $out_ptr) (i32.const 16)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $acc))

  ;; ---------------- schedule.ts exports ----------------

  (func (export "ng") (param $sky f64) (result f64)
    (if (i32.eqz (call $is_fin (local.get $sky)))
      (then (return (select (global.get $ONE) (global.get $Z) (f64.eq (local.get $sky) (f64.neg (global.get $INF)))))))
    (f64.sub (global.get $ONE) (call $ss_m (i32.const 50) (i32.const 340) (call $clamp01 (local.get $sky)))))

  (func (export "es") (param $day_frac f64) (result i32)
    (if (i32.eqz (call $is_fin (local.get $day_frac))) (then (return (i32.const 1))))
    (select (i32.const -1) (i32.const 1) (f64.lt (local.get $day_frac) (global.get $HALF))))

  (func (export "sr") (param $s32 i32) (result i32)
    (local $roll f64) (local $count i32) (local $i i32) (local $ptr i32)
    (local $az f64) (local $cy0 f64) (local $warm f64)
    (global.set $HS (local.get $s32))
    (if (f64.lt (local.tee $roll (call $hash_f64 (local.get $s32) (i32.const 19) (i32.const 101))) (call $c (i32.const 10))) (then (return (i32.const 0))))
    (local.set $count (select (i32.const 1) (i32.const 2) (f64.lt (local.get $roll) (call $c (i32.const 75)))))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $count)))
        (global.set $HA (i32.add (i32.const 200) (local.get $i)))
        (global.set $HB (i32.const 1))
        (local.set $ptr (i32.add (i32.const 288) (i32.mul (local.get $i) (i32.const 96))))
        (call $sph
          (local.tee $az (f64.mul (call $hf_n) (global.get $TWO_PI)))
          (f64.mul
            (select (global.get $NEG1) (global.get $ONE)
              (if (result i32) (i32.eqz (local.get $i))
                (then (f64.lt (call $hf_n) (global.get $HALF)))
                (else
                  (drop (call $hf_n))
                  (f64.gt (local.get $cy0) (global.get $Z)))))
            (call $hc_n (i32.const 34) (i32.const 52))))
        (f64.store (local.get $ptr) (global.get $TMP0))
        (f64.store offset=8 (local.get $ptr) (local.tee $cy0 (global.get $TMP2)))
        (f64.store offset=16 (local.get $ptr) (global.get $TMP1))
        (call $sph
          (f64.add (local.get $az) (call $hc_n (i32.const 60) (i32.const 190)))
          (call $hc_n (i32.const -70) (i32.const 140)))
        (f64.store offset=24 (local.get $ptr) (global.get $TMP0))
        (f64.store offset=32 (local.get $ptr) (global.get $TMP2))
        (f64.store offset=40 (local.get $ptr) (global.get $TMP1))
        (f64.store offset=48 (local.get $ptr) (f64.add (call $m (i32.const 12)) (f64.mul (call $c (i32.const 2)) (call $hf_n))))
        (f64.store offset=56 (local.get $ptr) (call $hc_n (select (i32.const 42) (i32.const 28) (i32.eqz (local.get $i))) (i32.const 22)))
        (f64.store offset=64 (local.get $ptr) (f64.add (call $c (i32.const 78)) (f64.mul (call $c (i32.const 22)) (local.tee $warm (call $hf_n)))))
        (f64.store offset=72 (local.get $ptr) (f64.sub (call $c (i32.const 96)) (f64.mul (call $c (i32.const 24)) (f64.abs (f64.sub (local.get $warm) (global.get $HALF))))))
        (f64.store offset=80 (local.get $ptr) (f64.sub (global.get $ONE) (f64.mul (call $c (i32.const 28)) (local.get $warm))))
        (f64.store offset=88 (local.get $ptr) (f64.mul (f64.sub (call $hf_n) (global.get $HALF)) (global.get $TWO_PI)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $count))

  ;; Evaluates meteors: batch_count <= 0 -> single step at 0x0200 using time_s;
  ;; batch_count > 0 -> up to 128 timestamps at 0xD500, output at 0x0500 (416 B/step), counts at 0xDD00.
  (func (export "em")
    (param $s32 i32) (param $time_s f64) (param $night_gain f64) (param $max_slots i32) (param $batch_count i32)
    (result i32)
    (local $n i32) (local $steps i32) (local $step i32) (local $base_ptr i32) (local $t f64)
    (local $i i32) (local $ptr i32) (local $active i32) (local $total i32) (local $warm i32)
    (local $u f64) (local $bright f64)
    (local.set $n (select (i32.const 4) (local.get $max_slots) (i32.gt_s (local.get $max_slots) (i32.const 4))))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.le_s (local.get $batch_count) (i32.const 0))
      (then
        (f64.store (i32.const 54528) (local.get $time_s))
        (local.set $steps (i32.const 1))
        (local.set $base_ptr (i32.const 512)))
      (else
        (local.set $steps (select (i32.const 128) (local.get $batch_count) (i32.gt_s (local.get $batch_count) (i32.const 128))))
        (local.set $base_ptr (i32.const 1280))))
    (global.set $HS (local.get $s32))
    (block $sdone
      (loop $slp
        (br_if $sdone (i32.ge_s (local.get $step) (local.get $steps)))
        (local.set $t (f64.load (i32.add (i32.const 54528) (i32.shl (local.get $step) (i32.const 3)))))
        (local.set $active (i32.const 0))
        (if (i32.eqz (i32.and (call $gt_fin (local.get $night_gain) (call $m (i32.const 1))) (call $is_fin (local.get $t))))
          (then (call $zero_slots (local.get $base_ptr) (i32.const 104) (local.get $n)))
          (else
            (local.set $i (i32.const 0))
            (block $done
              (loop $lp
                (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
                (local.set $ptr (i32.add (local.get $base_ptr) (i32.mul (local.get $i) (i32.const 104))))
                (if
                  (i32.eqz
                    (call $slot_phase
                      (i32.add (i32.const 400) (local.get $i))
                      (i32.add (i32.const 2000) (i32.mul (local.get $i) (i32.const 470)))
                      (i32.const 350)
                      (local.get $t)))
                  (then (return (i32.const -1))))
                (global.set $HB (i32.add (i32.const 500) (i32.mul (local.get $i) (i32.const 13))))
                (f64.store (local.get $ptr) (global.get $Z))
                (block $next
                  (br_if $next
                    (f64.eq
                      (local.tee $bright (call $pulse (global.get $TMP0) (call $hc_n (i32.const 78) (i32.const 48)) (local.get $night_gain)))
                      (global.get $Z)))
                  (local.set $u (global.get $TMP0))
                  (br_if $next (f64.le (local.tee $bright (f64.mul (local.get $bright) (call $hc_n (i32.const 125) (i32.const 110)))) (call $m (i32.const 5))))
                  (call $sph (f64.mul (call $hf_n) (global.get $TWO_PI)) (call $hc_n (i32.const 28) (i32.const 92)))
                  (call $st_tmp3 (i32.add (local.get $ptr) (i32.const 8)))
                  (if
                    (i32.eqz
                      (call $ortho_norm
                        (f64.add (call $m (i32.const 495)) (f64.mul (call $c (i32.const 45)) (call $hf_n)))
                        (call $hc_n (i32.const -55) (i32.const 110))
                        (call $hc_n (i32.const -35) (i32.const -35))))
                    (then
                      (global.set $TMP0 (f64.neg (f64.load offset=16 (local.get $ptr))))
                      (global.set $TMP1 (f64.load offset=8 (local.get $ptr)))
                      (global.set $TMP2 (global.get $Z))))
                  (call $st_tmp3 (i32.add (local.get $ptr) (i32.const 40)))
                  (local.set $warm (f64.lt (call $hf_n) (call $c (i32.const 65))))
                  (f64.store (local.get $ptr) (global.get $ONE))
                  (f64.store offset=32 (local.get $ptr) (call $hc_n (i32.const 14) (i32.const 16)))
                  (f64.store offset=64 (local.get $ptr) (local.get $u))
                  (f64.store offset=72 (local.get $ptr) (f64.mul (call $c (select (i32.const 100) (i32.const 72) (local.get $warm))) (local.get $bright)))
                  (f64.store offset=80 (local.get $ptr) (f64.mul (call $c (select (i32.const 94) (i32.const 98) (local.get $warm))) (local.get $bright)))
                  (f64.store offset=88 (local.get $ptr) (f64.mul (call $c (select (i32.const 82) (i32.const 100) (local.get $warm))) (local.get $bright)))
                  (f64.store offset=96 (local.get $ptr) (call $hc_n (i32.const 22) (i32.const 16)))
                  (local.set $active (i32.add (local.get $active) (i32.const 1))))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $lp)))))
        (i32.store8 (i32.add (i32.const 56576) (local.get $step)) (local.get $active))
        (local.set $total (i32.add (local.get $total) (local.get $active)))
        (local.set $base_ptr (i32.add (local.get $base_ptr) (i32.const 416)))
        (local.set $step (i32.add (local.get $step) (i32.const 1)))
        (br $slp)))
    (local.get $total))

  (func $clean_tint (param $x f64) (param $base i32) (param $wt i32) (param $str f64) (result f64)
    (f64.mul
      (f64.add (call $c (local.get $base))
        (f64.mul (call $c (local.get $wt))
          (select (local.get $x) (global.get $ONE) (i32.and (call $is_fin (local.get $x)) (f64.ge (local.get $x) (global.get $Z))))))
      (local.get $str)))

  ;; Corona output at 0x00A0: [0]=strength, [1]=diamondFlare, [2]=r, [3]=g, [4]=b, [5]=edgeSign,
  ;; [6..8]=starXYZ, [9]=starAlpha, [10..12]=diamondXYZ.
  (func (export "ec")
    (param $is_squares i32) (param $sun_vis f64)
    (param $sx f64) (param $sy f64) (param $sz f64)
    (param $raw_alpha f64) (param $tr f64) (param $tg f64) (param $tb f64)
    (param $raw_edge f64)
    (result f64)
    (local $p i32) (local $edge f64) (local $vis f64) (local $str f64)
    (local.set $p (i32.const 160))
    (call $zero_slots (local.get $p) (i32.const 8) (i32.const 5))
    (f64.store offset=40 (local.get $p)
      (local.tee $edge (select (global.get $NEG1) (global.get $ONE) (i32.and (call $is_fin (local.get $raw_edge)) (f64.lt (local.get $raw_edge) (global.get $Z))))))
    (if (i32.or (i32.eqz (local.get $is_squares)) (i32.eqz (call $is_fin (local.get $sun_vis))))
      (then (return (global.get $Z))))
    (local.set $vis (call $clamp01 (local.get $sun_vis)))
    (if
      (f64.le
        (local.tee $str
          (f64.mul (call $ss_m (i32.const 5) (i32.const 140) (local.get $vis)) (f64.sub (global.get $ONE) (call $ss_m (i32.const 240) (i32.const 960) (local.get $vis)))))
        (call $m (i32.const 1)))
      (then (return (global.get $Z))))
    (if (i32.eqz (call $norm3 (local.get $sx) (local.get $sy) (local.get $sz) (f64.const 1e-5)))
      (then
        (global.set $TMP0 (global.get $Z))
        (global.set $TMP1 (global.get $Z))
        (global.set $TMP2 (global.get $ONE))))
    (call $st_tmp3 (i32.const 208))
    (if (i32.eqz (call $ortho_norm (local.get $edge) (global.get $Z) (global.get $Z)))
      (then
        (global.set $TMP0 (global.get $Z))
        (global.set $TMP1 (local.get $edge))
        (global.set $TMP2 (global.get $Z))))
    (call $st_tmp3 (i32.const 240))
    (f64.store (local.get $p) (local.get $str))
    (f64.store offset=8 (local.get $p)
      (call $clamp01
        (f64.mul (call $ss_m (i32.const 6) (i32.const 75) (local.get $vis)) (f64.sub (global.get $ONE) (call $ss_m (i32.const 160) (i32.const 520) (local.get $vis))))))
    (f64.store offset=16 (local.get $p) (call $clean_tint (local.get $tr) (i32.const 72) (i32.const 28) (local.get $str)))
    (f64.store offset=24 (local.get $p) (call $clean_tint (local.get $tg) (i32.const 68) (i32.const 32) (local.get $str)))
    (f64.store offset=32 (local.get $p) (call $clean_tint (local.get $tb) (i32.const 62) (i32.const 38) (local.get $str)))
    (f64.store offset=72 (local.get $p)
      (select
        (f64.min (global.get $HALF) (f64.max (local.get $raw_alpha) (call $m (i32.const 3))))
        (call $m (i32.const 3))
        (call $is_fin (local.get $raw_alpha))))
    (local.get $str))

  ;; Evaluates arch storms: batch_count <= 0 -> single step at 0x0400 using time_s;
  ;; batch_count > 0 -> up to 256 timestamps at 0xD500, output at 0x0500 (128 B/step), counts at 0xDD00.
  (func (export "as")
    (param $s32 i32) (param $atm_density f64) (param $circ_m f64) (param $radius_m f64) (param $width_m f64)
    (param $ts0 f64) (param $s f64) (param $time_s f64) (param $night_gain f64) (param $max_slots i32) (param $batch_count i32)
    (result i32)
    (local $n i32) (local $steps i32) (local $step i32) (local $base_ptr i32) (local $t f64)
    (local $i i32) (local $ptr i32) (local $active i32) (local $total i32) (local $ok_ring i32)
    (local $raw_abs_s f64) (local $cam_s_norm f64) (local $half_w_over_r f64)
    (local $intensity f64) (local $phi f64)
    (local.set $n (select (i32.const 2) (local.get $max_slots) (i32.gt_s (local.get $max_slots) (i32.const 2))))
    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return (i32.const 0))))
    (if (i32.le_s (local.get $batch_count) (i32.const 0))
      (then
        (f64.store (i32.const 54528) (local.get $time_s))
        (local.set $steps (i32.const 1))
        (local.set $base_ptr (i32.const 1024)))
      (else
        (local.set $steps (select (i32.const 256) (local.get $batch_count) (i32.gt_s (local.get $batch_count) (i32.const 256))))
        (local.set $base_ptr (i32.const 1280))))
    (global.set $HS (local.get $s32))
    (if
      (local.tee $ok_ring
        (i32.and
          (i32.and (call $gt_fin (local.get $night_gain) (call $c (i32.const 15))) (call $gt_fin (local.get $atm_density) (call $c (i32.const 5))))
          (i32.and
            (i32.and (call $is_fin (local.get $ts0)) (call $is_fin (local.get $s)))
            (i32.and (call $gt_fin (local.get $circ_m) (global.get $Z)) (i32.and (call $gt_fin (local.get $radius_m) (global.get $Z)) (call $gt_fin (local.get $width_m) (global.get $Z)))))))
      (then
        (if (call $is_fin (local.tee $raw_abs_s (f64.add (f64.mul (local.get $ts0) (f64.convert_i32_s (i32.const 64))) (local.get $s))))
          (then (local.set $cam_s_norm (call $floor_mod_1 (f64.div (local.get $raw_abs_s) (local.get $circ_m))))))
        (local.set $half_w_over_r (f64.div (f64.mul (global.get $HALF) (local.get $width_m)) (local.get $radius_m)))))
    (block $sdone
      (loop $slp
        (br_if $sdone (i32.ge_s (local.get $step) (local.get $steps)))
        (local.set $t (f64.load (i32.add (i32.const 54528) (i32.shl (local.get $step) (i32.const 3)))))
        (local.set $active (i32.const 0))
        (if (i32.or (i32.eqz (local.get $ok_ring)) (i32.eqz (call $is_fin (local.get $t))))
          (then (call $zero_slots (local.get $base_ptr) (i32.const 64) (local.get $n)))
          (else
            (local.set $i (i32.const 0))
            (block $done
              (loop $lp
                (br_if $done (i32.ge_s (local.get $i) (local.get $n)))
                (local.set $ptr (i32.add (local.get $base_ptr) (i32.shl (local.get $i) (i32.const 6))))
                (if
                  (i32.eqz
                    (call $slot_phase
                      (i32.add (i32.const 700) (local.get $i))
                      (i32.add (i32.const 1250) (i32.mul (local.get $i) (i32.const 530)))
                      (i32.const 200)
                      (local.get $t)))
                  (then (return (i32.const -1))))
                (f64.store (local.get $ptr) (global.get $Z))
                (block $next
                  (br_if $next
                    (f64.le
                      (local.tee $intensity (f64.mul (call $pulse (global.get $TMP0) (call $c (i32.const 160)) (local.get $night_gain)) (call $c (i32.const 65))))
                      (call $c (i32.const 1))))
                  (global.set $HB (i32.add (i32.const 710) (i32.mul (local.get $i) (i32.const 7))))
                  (local.set $phi
                    (f64.mul
                      (select (global.get $NEG1) (global.get $ONE) (f64.lt (call $hf_n) (global.get $HALF)))
                      (call $hc_n (i32.const 55) (i32.const 185))))
                  (br_if $next
                    (i32.eqz
                      (call $norm3
                        (call $trig (local.get $phi) (i32.const 0))
                        (f64.mul (call $hc_n (i32.const -70) (i32.const 140)) (local.get $half_w_over_r))
                        (f64.sub (global.get $ONE) (call $trig (local.get $phi) (i32.const 1)))
                        (f64.const 1e-4))))
                  (f64.store (local.get $ptr) (global.get $ONE))
                  (call $st_tmp3 (i32.add (local.get $ptr) (i32.const 8)))
                  (f64.store offset=32 (local.get $ptr)
                    (f64.add (call $c (i32.const 1))
                      (f64.mul (call $m (i32.const 8))
                        (call $hash_f64 (local.get $s32)
                          (i32.trunc_f64_s (f64.floor (f64.mul (call $floor_mod_1 (f64.add (local.get $cam_s_norm) (f64.div (local.get $phi) (global.get $TWO_PI)))) (f64.convert_i32_s (i32.const 64)))))
                          (i32.add (i32.const 713) (local.get $i))))))
                  (f64.store offset=40 (local.get $ptr) (f64.mul (call $c (i32.const 58)) (local.get $intensity)))
                  (f64.store offset=48 (local.get $ptr) (f64.mul (call $c (i32.const 72)) (local.get $intensity)))
                  (f64.store offset=56 (local.get $ptr) (local.get $intensity))
                  (local.set $active (i32.add (local.get $active) (i32.const 1))))
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $lp)))))
        (i32.store8 (i32.add (i32.const 56576) (local.get $step)) (local.get $active))
        (local.set $total (i32.add (local.get $total) (local.get $active)))
        (local.set $base_ptr (i32.add (local.get $base_ptr) (i32.const 128)))
        (local.set $step (i32.add (local.get $step) (i32.const 1)))
        (br $slp)))
    (local.get $total))
)
