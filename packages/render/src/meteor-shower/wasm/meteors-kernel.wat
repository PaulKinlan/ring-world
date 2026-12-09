(module
  ;; Self-contained zero-import WAT/WASM kernel for upper-atmosphere meteor shower
  ;; trajectory filtering, s=0 seam wrapping, direction normalization, and GPU buffer packing (`Refs #736`).
  ;; Fixed static 1-page linear memory (64 KiB, 0 memory.grow).
  ;;
  ;; Output buffers (bytes 0..831):
  ;;   0:  OUT_UNIFORMS(f32[12], 48 B)
  ;;   64: OUT_STORAGE(f32[192], 768 B = 16 * 12 floats)
  ;;
  ;; Input SOA chunk (MAX_CHUNK = 512, bytes 1024..50687):
  ;;   1024:  IN_TS0(f64[512]),  5120:  IN_S(f64[512]),      9216:  IN_U(f64[512]),
  ;;   13312: IN_H(f64[512]),    17408: IN_DIRS(f64[512]),   21504: IN_DIRU(f64[512]),
  ;;   25600: IN_DIRH(f64[512]), 29696: IN_LEN(f64[512]),    33792: IN_WIDTH(f64[512]),
  ;;   37888: IN_DROP(f64[512]), 41984: IN_INTENSITY(f64[512]), 46080: IN_PHASE(f64[512]),
  ;;   50176: IN_PALETTE(u8[512])
  (memory (export "mem") 1 1)

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
  )

  ;; Matches meteors.ts clampFinite: strips -0 -> +0 and returns fallback on non-finite.
  (func $clampFinite (param $v f64) (param $lo f64) (param $hi f64) (param $fb f64) (result f64)
    (local $c f64)
    (if (i32.eqz (call $isFinite (local.get $v)))
      (then (return (local.get $fb))))
    (local.set $c (f64.min (f64.max (local.get $v) (local.get $lo)) (local.get $hi)))
    (select (f64.const 0) (local.get $c) (f64.eq (local.get $c) (f64.const 0)))
  )

  ;; Exact exponent-scaled IEEE 754 fmod(a, n) for finite normal n > 0.
  (func $fmod (param $a f64) (param $n f64) (result f64)
    (local $x f64) (local $ax f64) (local $d f64)
    (local $ix i64) (local $in i64) (local $ex i64) (local $en i64) (local $sh i64)
    (if (i32.or
          (i32.eqz (call $isFinite (local.get $a)))
          (i32.or (i32.eqz (call $isFinite (local.get $n))) (f64.le (local.get $n) (f64.const 0))))
      (then (return (f64.const nan))))
    (local.set $ax (f64.abs (local.get $a)))
    (if (f64.lt (local.get $ax) (local.get $n))
      (then (return (local.get $a))))
    (local.set $x (local.get $ax))
    (local.set $in (i64.reinterpret_f64 (local.get $n)))
    (local.set $en (i64.and (i64.shr_u (local.get $in) (i64.const 52)) (i64.const 0x7ff)))
    (if (i64.eqz (local.get $en))
      (then (return (f64.const nan))))
    (block $done
      (loop $lp
        (br_if $done (f64.lt (local.get $x) (local.get $n)))
        (local.set $ix (i64.reinterpret_f64 (local.get $x)))
        (local.set $ex (i64.and (i64.shr_u (local.get $ix) (i64.const 52)) (i64.const 0x7ff)))
        (local.set $sh (i64.sub (local.get $ex) (local.get $en)))
        (local.set $d (f64.reinterpret_i64 (i64.add (local.get $in) (i64.shl (local.get $sh) (i64.const 52)))))
        (if (f64.gt (local.get $d) (local.get $x))
          (then (local.set $d (f64.mul (local.get $d) (f64.const 0.5)))))
        (local.set $x (f64.sub (local.get $x) (local.get $d)))
        (br $lp)))
    (select (f64.neg (local.get $x)) (local.get $x) (f64.lt (local.get $a) (f64.const 0)))
  )

  (func $deltaPosS
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64) (param $tiles f64)
    (result f64)
    (local $dt f64) (local $half f64) (local $d f64)
    (local.set $dt (call $fmod (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $half (f64.mul (local.get $tiles) (f64.const 0.5)))
    (if (f64.gt (local.get $dt) (local.get $half))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else (if (f64.lt (local.get $dt) (f64.neg (local.get $half)))
        (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles)))))))
    (local.set $d (call $fmod
      (f64.add (f64.mul (local.get $dt) (f64.const 64)) (f64.sub (local.get $bS) (local.get $aS)))
      (local.get $C)))
    (local.set $half (f64.mul (local.get $C) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $half))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else (if (f64.le (local.get $d) (f64.neg (local.get $half)))
        (then (local.set $d (f64.add (local.get $d) (local.get $C)))))))
    (select (f64.const 0) (local.get $d) (f64.eq (local.get $d) (f64.const 0)))
  )

  ;; Filters, seam-wraps, normalizes & packs up to 512 candidate meteors into OUT_STORAGE (max 16).
  (func $packMeteorsChunk (export "packMeteorsChunk")
    (param $inCount i32) (param $curCount i32)
    (param $viewTs0 f64) (param $viewS f64) (param $viewU f64)
    (param $circM f64) (param $twilightFade f64)
    (result i32)
    (local $tiles f64) (local $i i32) (local $off8 i32) (local $outOff i32)
    (local $ts0 f64) (local $s f64) (local $u f64) (local $h f64)
    (local $inten f64) (local $lenM f64)
    (local $dx f64) (local $dy f64) (local $dz f64) (local $len2 f64) (local $invLen f64)
    (local $ds f64) (local $du f64) (local $r2 f64)
    (if (i32.or (i32.le_s (local.get $inCount) (i32.const 0)) (i32.ge_s (local.get $curCount) (i32.const 16)))
      (then (return (local.get $curCount))))
    (if (i32.gt_s (local.get $inCount) (i32.const 512))
      (then (local.set $inCount (i32.const 512))))
    (local.set $tiles (f64.div (local.get $circM) (f64.const 64)))
    (local.set $i (i32.const 0))
    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $inCount)))
        (br_if $done (i32.ge_s (local.get $curCount) (i32.const 16)))
        (block $next
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $ts0 (f64.load offset=1024 (local.get $off8)))
          (local.set $s (f64.load offset=5120 (local.get $off8)))
          (local.set $u (f64.load offset=9216 (local.get $off8)))
          (local.set $h (f64.load offset=13312 (local.get $off8)))
          (br_if $next
            (i32.or
              (i32.or (i32.eqz (call $isFinite (local.get $ts0))) (i32.eqz (call $isFinite (local.get $s))))
              (i32.or (i32.eqz (call $isFinite (local.get $u))) (i32.eqz (call $isFinite (local.get $h))))))
          (local.set $inten
            (f64.mul (call $clampFinite (f64.load offset=41984 (local.get $off8)) (f64.const 0) (f64.const 2) (f64.const 0))
              (local.get $twilightFade)))
          (br_if $next (f64.le (local.get $inten) (f64.const 0.02)))
          (local.set $lenM (call $clampFinite (f64.load offset=29696 (local.get $off8)) (f64.const 0) (f64.const 45000) (f64.const 0)))
          (br_if $next (f64.le (local.get $lenM) (f64.const 1)))
          (local.set $dx (f64.load offset=17408 (local.get $off8)))
          (local.set $dx (select (local.get $dx) (f64.const 0) (call $isFinite (local.get $dx))))
          (local.set $dy (f64.load offset=21504 (local.get $off8)))
          (local.set $dy (select (local.get $dy) (f64.const 0) (call $isFinite (local.get $dy))))
          (local.set $dz (f64.load offset=25600 (local.get $off8)))
          (local.set $dz (select (local.get $dz) (f64.const 0) (call $isFinite (local.get $dz))))
          (local.set $len2 (f64.add (f64.mul (local.get $dx) (local.get $dx))
            (f64.add (f64.mul (local.get $dy) (local.get $dy)) (f64.mul (local.get $dz) (local.get $dz)))))
          (br_if $next (i32.or (i32.eqz (call $isFinite (local.get $len2))) (f64.le (local.get $len2) (f64.const 1e-8))))
          (local.set $ds (call $deltaPosS (local.get $viewTs0) (local.get $viewS) (local.get $ts0) (local.get $s) (local.get $circM) (local.get $tiles)))
          (local.set $du (f64.sub (local.get $u) (local.get $viewU)))
          (br_if $next (i32.or (i32.eqz (call $isFinite (local.get $ds))) (i32.eqz (call $isFinite (local.get $du)))))
          (local.set $r2 (f64.add (f64.mul (local.get $ds) (local.get $ds)) (f64.mul (local.get $du) (local.get $du))))
          (br_if $next (f64.gt (local.get $r2) (f64.const 57600000000)))
          (local.set $invLen (f64.div (f64.const 1) (f64.sqrt (local.get $len2))))
          ;; 12 floats * 4 bytes = 48 bytes per node, starting at offset 64
          (local.set $outOff (i32.add (i32.const 64) (i32.mul (local.get $curCount) (i32.const 48))))
          (f32.store (local.get $outOff) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=4 (local.get $outOff) (f32.demote_f64 (local.get $du)))
          (f32.store offset=8 (local.get $outOff) (f32.demote_f64 (local.get $h)))
          (f32.store offset=12 (local.get $outOff)
            (f32.demote_f64 (call $clampFinite (f64.load offset=33792 (local.get $off8)) (f64.const 1.5) (f64.const 160) (f64.const 26))))
          (f32.store offset=16 (local.get $outOff) (f32.demote_f64 (f64.mul (f64.mul (local.get $dx) (local.get $invLen)) (local.get $lenM))))
          (f32.store offset=20 (local.get $outOff) (f32.demote_f64 (f64.mul (f64.mul (local.get $dy) (local.get $invLen)) (local.get $lenM))))
          (f32.store offset=24 (local.get $outOff) (f32.demote_f64 (f64.mul (f64.mul (local.get $dz) (local.get $invLen)) (local.get $lenM))))
          (f32.store offset=28 (local.get $outOff) (f32.demote_f64 (local.get $inten)))
          (f32.store offset=32 (local.get $outOff) (f32.convert_i32_u (i32.load8_u offset=50176 (local.get $i))))
          (f32.store offset=36 (local.get $outOff)
            (f32.demote_f64 (call $clampFinite (f64.load offset=37888 (local.get $off8)) (f64.const 0) (f64.const 4000) (f64.const 320))))
          (f32.store offset=40 (local.get $outOff)
            (f32.demote_f64 (call $clampFinite (f64.load offset=46080 (local.get $off8)) (f64.const -100) (f64.const 100) (f64.const 0))))
          (f32.store offset=44 (local.get $outOff) (f32.const 1))
          (local.set $curCount (i32.add (local.get $curCount) (i32.const 1))))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)))
    (local.get $curCount)
  )

  ;; Writes OUT_UNIFORMS @ byte 0..47.
  (func $writeMeteorUniforms (export "writeMeteorUniforms")
    (param $count i32) (param $twilightFade f64) (param $timeS f64) (param $reducedMotion i32)
    (result i32)
    (if (i32.le_s (local.get $count) (i32.const 0))
      (then (return (i32.const 0))))
    (f32.store (i32.const 0) (f32.convert_i32_s (local.get $count)))
    (f32.store (i32.const 4) (f32.demote_f64 (select (local.get $timeS) (f64.const 0) (call $isFinite (local.get $timeS)))))
    (f32.store (i32.const 8) (select (f32.const 1) (f32.const 0) (local.get $reducedMotion)))
    (f32.store (i32.const 12) (select (f32.const 0) (f32.const 0.25) (local.get $reducedMotion)))
    (f32.store (i32.const 16) (f32.const 1))
    (f32.store (i32.const 20) (f32.const 0.98))
    (f32.store (i32.const 24) (f32.const 0.96))
    (f32.store (i32.const 28) (f32.const 6))
    (f32.store (i32.const 32) (f32.demote_f64 (local.get $twilightFade)))
    (f32.store (i32.const 36) (f32.const 1))
    (f32.store (i32.const 40) (f32.const 0))
    (f32.store (i32.const 44) (f32.const 0))
    (local.get $count)
  )

  ;; Combined 1-call filter + uniform pack for <= 512 candidate streaks.
  (func (export "packMeteorsSinglePass")
    (param $inCount i32) (param $viewTs0 f64) (param $viewS f64) (param $viewU f64)
    (param $circM f64) (param $twilightFade f64) (param $timeS f64) (param $reducedMotion i32)
    (result i32)
    (call $writeMeteorUniforms
      (call $packMeteorsChunk
        (local.get $inCount) (i32.const 0)
        (local.get $viewTs0) (local.get $viewS) (local.get $viewU)
        (local.get $circM) (local.get $twilightFade))
      (local.get $twilightFade) (local.get $timeS) (local.get $reducedMotion))
  )
)
