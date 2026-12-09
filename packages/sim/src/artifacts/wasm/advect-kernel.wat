(module
  ;; Self-contained zero-import WAT/WASM RK2 river-bottle advection kernel (`Refs #736`).
  ;; Fixed static 2-page linear memory (128 KiB, 0 memory.grow).
  ;;
  ;; State block ST_F64 @ byte 0..159:
  ;;   [0..3]   p0.ts0, p0.s, p0.u, p0.h
  ;;   [4..5]   C, halfW
  ;;   [6..8]   traveledM, lastSimS, hDt
  ;;   [9..11]  mid.ts0, mid.s, mid.u
  ;;   [12..14] next.ts0, next.s, next.u
  ;;   [15..16] v1S, v1U
  ;;   [17..18] activeS0Surf, tiles
  ;; ST_I32 @ byte 256..263:
  ;;   [0] stallCount, [1] substeps
  ;;
  ;; Batch SOA buffers (MAX_BATCH = 512) @ byte 512..105471:
  ;;   512: ts0, 4608: s, 8704: u, 12800: h, 16896: traveledM, 20992: lastSimS,
  ;;   25088: midTs0, 29184: midS, 33280: midU, 37376: nextTs0, 41472: nextS, 45568: nextU,
  ;;   49664: flowS0, 53760: flowU0, 57856: surf0, 61952: depth0,
  ;;   66048: flowSM, 70144: flowUM, 74240: depthM,
  ;;   78336: flowS1, 82432: flowU1, 86528: surf1, 90624: depth1,
  ;;   94720: v1S, 98816: v1U,
  ;;   102912: kind0(u8), 103424: kindM(u8), 103936: kind1(u8), 104448: stall(u8), 104960: state(u8)
  (memory (export "mem") 2 2)

  (global $gVx (mut f64) (f64.const 0))
  (global $gVy (mut f64) (f64.const 0))

  (func $isFinite (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0))
  )

  (func $isFinitePos (param $ts0 f64) (param $s f64) (param $u f64) (param $h f64) (result i32)
    (i32.and
      (i32.and
        (f64.le (f64.abs (local.get $ts0)) (f64.const 1e15))
        (f64.le (f64.abs (local.get $s)) (f64.const 1e15)))
      (i32.and
        (call $isFinite (local.get $u))
        (call $isFinite (local.get $h))))
  )

  ;; Overflow-safe IEEE 754 hypot matching V8 Math.hypot bit-for-bit.
  (func $hypot (param $a f64) (param $b f64) (result f64)
    (local $ax f64) (local $ay f64) (local $mx f64) (local $mn f64) (local $r f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (if (i32.or (f64.eq (local.get $ax) (f64.const inf)) (f64.eq (local.get $ay) (f64.const inf)))
      (then (return (f64.const inf))))
    (local.set $mx (f64.max (local.get $ax) (local.get $ay)))
    (local.set $mn (f64.min (local.get $ax) (local.get $ay)))
    (if (f64.eq (local.get $mx) (f64.const 0))
      (then (return (f64.const 0))))
    (local.set $r (f64.div (local.get $mn) (local.get $mx)))
    (f64.mul (local.get $mx) (f64.sqrt (f64.add (f64.const 1) (f64.mul (local.get $r) (local.get $r)))))
  )

  ;; Exact IEEE 754 fmod(a, n) for finite n > 0.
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
    (if (i64.gt_u (local.get $en) (i64.const 0))
      (then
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
            (br $lp))))
      (else
        (block $done2
          (loop $outer
            (br_if $done2 (f64.lt (local.get $x) (local.get $n)))
            (local.set $d (local.get $n))
            (block $stop
              (loop $grow
                (local.set $ax (f64.add (local.get $d) (local.get $d)))
                (br_if $stop (f64.gt (local.get $ax) (local.get $x)))
                (br_if $stop (f64.eq (local.get $ax) (local.get $d)))
                (local.set $d (local.get $ax))
                (br $grow)))
            (local.set $x (f64.sub (local.get $x) (local.get $d)))
            (br $outer)))))
    (if (result f64) (f64.lt (local.get $a) (f64.const 0))
      (then (f64.neg (local.get $x)))
      (else (local.get $x)))
  )

  (func $floorMod (param $a f64) (param $n f64) (result f64)
    (local $r f64) (local $w f64)
    (local.set $r (call $fmod (local.get $a) (local.get $n)))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0))))
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $w (f64.add (local.get $r) (local.get $n)))
        (return (select (f64.const 0) (local.get $w) (f64.ge (local.get $w) (local.get $n))))))
    (local.get $r)
  )

  ;; Clamps u to [-halfW, halfW], normalises (ts0, s) across tile & ring boundaries,
  ;; verifies isFinitePos, and stores (nts0, ns, safeU) at mem[outTs0], mem[outS], mem[outU].
  (func $writeClampedPos
    (param $ts0 f64) (param $s f64) (param $u f64) (param $h f64)
    (param $tiles f64) (param $halfW f64)
    (param $pTs0 i32) (param $pS i32) (param $pU i32)
    (result i32)
    (local $safeU f64) (local $nts0 f64) (local $ns f64) (local $ts0F f64) (local $carry f64)
    (local.set $safeU (local.get $u))
    (if (f64.lt (local.get $safeU) (f64.neg (local.get $halfW)))
      (then (local.set $safeU (f64.neg (local.get $halfW))))
      (else (if (f64.gt (local.get $safeU) (local.get $halfW))
        (then (local.set $safeU (local.get $halfW))))))
    (if (i32.and
          (i32.and (f64.ge (local.get $s) (f64.const 0)) (f64.lt (local.get $s) (f64.const 64)))
          (i32.and
            (f64.eq (local.get $ts0) (f64.trunc (local.get $ts0)))
            (i32.and (f64.ge (local.get $ts0) (f64.const 0)) (f64.lt (local.get $ts0) (local.get $tiles)))))
      (then
        (local.set $nts0 (local.get $ts0))
        (local.set $ns (local.get $s)))
      (else
        (local.set $ts0F (f64.floor (local.get $ts0)))
        (local.set $ns (f64.add (local.get $s) (f64.mul (f64.sub (local.get $ts0) (local.get $ts0F)) (f64.const 64))))
        (local.set $carry (f64.floor (f64.div (local.get $ns) (f64.const 64))))
        (local.set $ns (f64.sub (local.get $ns) (f64.mul (local.get $carry) (f64.const 64))))
        (if (f64.ge (local.get $ns) (f64.const 64))
          (then
            (local.set $ns (f64.const 0))
            (local.set $carry (f64.add (local.get $carry) (f64.const 1))))
          (else (if (f64.lt (local.get $ns) (f64.const 0))
            (then (local.set $ns (f64.const 0))))))
        (local.set $nts0 (call $floorMod (f64.add (local.get $ts0F) (local.get $carry)) (local.get $tiles)))
        (if (f64.eq (local.get $ns) (f64.const 0))
          (then (local.set $ns (f64.const 0))))))
    (if (i32.eqz (call $isFinitePos (local.get $nts0) (local.get $ns) (local.get $safeU) (local.get $h)))
      (then (return (i32.const 0))))
    (f64.store (local.get $pTs0) (local.get $nts0))
    (f64.store (local.get $pS) (local.get $ns))
    (f64.store (local.get $pU) (local.get $safeU))
    (i32.const 1)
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

  (func $scaledVelocity (param $fs f64) (param $fu f64) (result f64)
    (local $sp f64) (local $vx f64) (local $vy f64) (local $mag f64) (local $sc f64)
    (if (i32.or (i32.eqz (call $isFinite (local.get $fs))) (i32.eqz (call $isFinite (local.get $fu))))
      (then
        (global.set $gVx (f64.const 0))
        (global.set $gVy (f64.const 0))
        (return (f64.const -1))))
    (local.set $sp (call $hypot (local.get $fs) (local.get $fu)))
    (if (i32.eqz (call $isFinite (local.get $sp)))
      (then
        (global.set $gVx (f64.const 0))
        (global.set $gVy (f64.const 0))
        (return (f64.const -1))))
    (local.set $vx (f64.mul (local.get $fs) (f64.const 0.85)))
    (local.set $vy (f64.mul (local.get $fu) (f64.const 0.85)))
    (local.set $mag (call $hypot (local.get $vx) (local.get $vy)))
    (if (i32.and (f64.gt (local.get $mag) (f64.const 6)) (f64.gt (local.get $mag) (f64.const 0)))
      (then
        (local.set $sc (f64.div (f64.const 6) (local.get $mag)))
        (local.set $vx (f64.mul (local.get $vx) (local.get $sc)))
        (local.set $vy (f64.mul (local.get $vy) (local.get $sc)))))
    (global.set $gVx (local.get $vx))
    (global.set $gVy (local.get $vy))
    (local.get $sp)
  )

  ;; kindCode: 0 = missing, 1 = flowing surface (river/stream/lake), 2 = sea, 3 = dry/groundwater
  (func $isDryOrShallow (param $kind i32) (param $depthM f64) (result i32)
    (if (i32.and (i32.ne (local.get $kind) (i32.const 1)) (i32.ne (local.get $kind) (i32.const 2)))
      (then (return (i32.const 1))))
    (if (i32.or (i32.eqz (call $isFinite (local.get $depthM))) (f64.lt (local.get $depthM) (f64.const 0.05)))
      (then (return (i32.const 1))))
    (i32.const 0)
  )

  (func $advLastSimS (param $ptr i32) (param $dt f64)
    (local $cur f64)
    (local.set $cur (f64.load (local.get $ptr)))
    (if (call $isFinite (local.get $cur))
      (then (f64.store (local.get $ptr) (f64.add (local.get $cur) (local.get $dt))))
      (else (f64.store (local.get $ptr) (local.get $dt))))
  )

  (func $addTraveled (param $ptr i32) (param $dist f64)
    (local $cur f64)
    (if (i32.and (call $isFinite (local.get $dist)) (f64.gt (local.get $dist) (f64.const 0)))
      (then
        (local.set $cur (f64.load (local.get $ptr)))
        (if (i32.and (call $isFinite (local.get $cur)) (f64.ge (local.get $cur) (f64.const 0)))
          (then (f64.store (local.get $ptr) (f64.add (local.get $cur) (local.get $dist))))
          (else (f64.store (local.get $ptr) (local.get $dist))))))
  )

  ;; Validates inputs, normalises initial p0 into ST_F64[0..3], returns substeps >= 1 or 0 if invalid/overflow.
  (func (export "initBottleStep")
    (param $ts0 f64) (param $s f64) (param $u f64) (param $h f64)
    (param $traveledM f64) (param $lastSimS f64)
    (param $C f64) (param $W f64) (param $dtS f64) (param $stallCount i32)
    (result i32)
    (local $tiles f64) (local $halfW f64) (local $totDt f64) (local $sub f64) (local $nSub i32)
    (if (i32.or
          (i32.or (i32.eqz (call $isFinite (local.get $dtS))) (f64.le (local.get $dtS) (f64.const 0)))
          (i32.or
            (i32.or (i32.eqz (call $isFinite (local.get $C))) (f64.le (local.get $C) (f64.const 0)))
            (i32.or (i32.eqz (call $isFinite (local.get $W))) (f64.le (local.get $W) (f64.const 0)))))
      (then (return (i32.const 0))))
    (if (i32.eqz (call $isFinitePos (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)))
      (then (return (i32.const 0))))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64)))
    (local.set $halfW (f64.mul (local.get $W) (f64.const 0.5)))
    (if (i32.eqz (call $writeClampedPos
          (local.get $ts0) (local.get $s) (local.get $u) (local.get $h)
          (local.get $tiles) (local.get $halfW) (i32.const 0) (i32.const 8) (i32.const 16)))
      (then (return (i32.const 0))))
    (f64.store (i32.const 24) (local.get $h))
    (f64.store (i32.const 32) (local.get $C))
    (f64.store (i32.const 40) (local.get $halfW))
    (f64.store (i32.const 48)
      (select (f64.const 0) (local.get $traveledM)
        (i32.or (i32.eqz (call $isFinite (local.get $traveledM))) (f64.lt (local.get $traveledM) (f64.const 0)))))
    (f64.store (i32.const 56) (local.get $lastSimS))
    (local.set $totDt (f64.min (local.get $dtS) (f64.const 3600)))
    (local.set $sub (f64.max (f64.const 1) (f64.ceil (f64.mul (local.get $totDt) (f64.const 0.5)))))
    (local.set $nSub (i32.trunc_f64_s (local.get $sub)))
    (f64.store (i32.const 64) (f64.div (local.get $totDt) (local.get $sub)))
    (f64.store (i32.const 144) (local.get $tiles))
    (i32.store (i32.const 256) (local.get $stallCount))
    (i32.store (i32.const 260) (local.get $nSub))
    (local.get $nSub)
  )

  ;; Evaluates s0. Returns: 0 = beached, 1 = stalled continue, 2 = need mid, -1 = overflow.
  (func (export "beginSubstep")
    (param $kind0 i32) (param $surf0 f64) (param $depth0 f64) (param $flowS0 f64) (param $flowU0 f64)
    (result i32)
    (local $sp f64) (local $sc i32) (local $hDt f64)
    (local.set $hDt (f64.load (i32.const 64)))
    (if (i32.or (call $isDryOrShallow (local.get $kind0) (local.get $depth0)) (i32.eq (local.get $kind0) (i32.const 2)))
      (then
        (if (i32.and
              (i32.or (i32.eq (local.get $kind0) (i32.const 1)) (i32.eq (local.get $kind0) (i32.const 2)))
              (call $isFinite (local.get $surf0)))
          (then (f64.store (i32.const 24) (local.get $surf0))))
        (call $advLastSimS (i32.const 56) (local.get $hDt))
        (i32.store (i32.const 256) (i32.const 0))
        (return (i32.const 0))))
    (f64.store (i32.const 136) (local.get $surf0))
    (local.set $sp (call $scaledVelocity (local.get $flowS0) (local.get $flowU0)))
    (if (f64.lt (local.get $sp) (f64.const 0.05))
      (then
        (if (call $isFinite (local.get $surf0))
          (then (f64.store (i32.const 24) (local.get $surf0))))
        (call $advLastSimS (i32.const 56) (local.get $hDt))
        (local.set $sc (i32.add (i32.load (i32.const 256)) (i32.const 1)))
        (if (i32.ge_s (local.get $sc) (i32.const 2))
          (then
            (i32.store (i32.const 256) (i32.const 0))
            (return (i32.const 0))))
        (i32.store (i32.const 256) (local.get $sc))
        (return (i32.const 1))))
    (i32.store (i32.const 256) (i32.const 0))
    (f64.store (i32.const 120) (global.get $gVx))
    (f64.store (i32.const 128) (global.get $gVy))
    (if (i32.eqz (call $writeClampedPos
          (f64.load (i32.const 0))
          (f64.add (f64.load (i32.const 8)) (f64.mul (global.get $gVx) (f64.mul (f64.const 0.5) (local.get $hDt))))
          (f64.add (f64.load (i32.const 16)) (f64.mul (global.get $gVy) (f64.mul (f64.const 0.5) (local.get $hDt))))
          (f64.load (i32.const 24))
          (f64.load (i32.const 144))
          (f64.load (i32.const 40))
          (i32.const 72) (i32.const 80) (i32.const 88)))
      (then (return (i32.const -1))))
    (i32.const 2)
  )

  ;; Evaluates sMid -> next pos & traveledM delta. Returns 1 = ok, -1 = overflow.
  (func (export "midSubstep")
    (param $kindM i32) (param $depthM f64) (param $flowSM f64) (param $flowUM f64)
    (result i32)
    (local $v2S f64) (local $v2U f64) (local $hDt f64) (local $ds f64) (local $du f64)
    (local.set $v2S (f64.load (i32.const 120)))
    (local.set $v2U (f64.load (i32.const 128)))
    (if (i32.and
          (i32.eq (local.get $kindM) (i32.const 1))
          (i32.eqz (call $isDryOrShallow (local.get $kindM) (local.get $depthM))))
      (then
        (if (f64.ge (call $scaledVelocity (local.get $flowSM) (local.get $flowUM)) (f64.const 0.05))
          (then
            (local.set $v2S (global.get $gVx))
            (local.set $v2U (global.get $gVy))))))
    (local.set $hDt (f64.load (i32.const 64)))
    (if (i32.eqz (call $writeClampedPos
          (f64.load (i32.const 0))
          (f64.add (f64.load (i32.const 8)) (f64.mul (local.get $v2S) (local.get $hDt)))
          (f64.add (f64.load (i32.const 16)) (f64.mul (local.get $v2U) (local.get $hDt)))
          (f64.load (i32.const 24))
          (f64.load (i32.const 144))
          (f64.load (i32.const 40))
          (i32.const 96) (i32.const 104) (i32.const 112)))
      (then (return (i32.const -1))))
    (local.set $ds (call $deltaPosS
      (f64.load (i32.const 0)) (f64.load (i32.const 8))
      (f64.load (i32.const 96)) (f64.load (i32.const 104))
      (f64.load (i32.const 32)) (f64.load (i32.const 144))))
    (local.set $du (f64.sub (f64.load (i32.const 112)) (f64.load (i32.const 16))))
    (call $addTraveled (i32.const 48) (call $hypot (local.get $ds) (local.get $du)))
    (i32.const 1)
  )

  ;; Commits next pos, updates h, lastSimS, stallCount. Returns 0 = beached, 1 = continue.
  (func (export "endSubstep")
    (param $kind1 i32) (param $surf1 f64) (param $depth1 f64) (param $flowS1 f64) (param $flowU1 f64)
    (result i32)
    (local $flow1 f64)
    (f64.store (i32.const 0) (f64.load (i32.const 96)))
    (f64.store (i32.const 8) (f64.load (i32.const 104)))
    (f64.store (i32.const 16) (f64.load (i32.const 112)))
    (if (i32.and
          (i32.or (i32.eq (local.get $kind1) (i32.const 1)) (i32.eq (local.get $kind1) (i32.const 2)))
          (call $isFinite (local.get $surf1)))
      (then (f64.store (i32.const 24) (local.get $surf1)))
      (else
        (if (call $isFinite (f64.load (i32.const 136)))
          (then (f64.store (i32.const 24) (f64.load (i32.const 136)))))))
    (call $advLastSimS (i32.const 56) (f64.load (i32.const 64)))
    (if (i32.or (call $isDryOrShallow (local.get $kind1) (local.get $depth1)) (i32.eq (local.get $kind1) (i32.const 2)))
      (then
        (i32.store (i32.const 256) (i32.const 0))
        (return (i32.const 0))))
    (local.set $flow1 (f64.const 0))
    (if (i32.and (call $isFinite (local.get $flowS1)) (call $isFinite (local.get $flowU1)))
      (then (local.set $flow1 (call $hypot (local.get $flowS1) (local.get $flowU1)))))
    (if (f64.lt (local.get $flow1) (f64.const 0.05))
      (then (i32.store (i32.const 256) (i32.const 1))))
    (i32.const 1)
  )

  ;; Batch RK2 uniform-substep pass over count <= 512 bottles in linear memory for `steps` steps.
  (func (export "advectUniformBatch")
    (param $count i32) (param $steps i32) (param $C f64) (param $W f64) (param $hDt f64)
    (param $flowS f64) (param $flowU f64) (param $surfM f64)
    (result i32)
    (local $i i32) (local $k i32) (local $off i32) (local $tiles f64) (local $halfW f64)
    (local $sp f64) (local $vx f64) (local $vy f64) (local $ds f64) (local $du f64)
    (local $prevTs0 f64) (local $prevS f64) (local $prevU f64)
    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (i32.le_s (local.get $steps) (i32.const 0)))
      (then (return (i32.const 0))))
    (if (i32.gt_s (local.get $count) (i32.const 512))
      (then (local.set $count (i32.const 512))))
    (local.set $sp (call $scaledVelocity (local.get $flowS) (local.get $flowU)))
    (if (f64.lt (local.get $sp) (f64.const 0.05))
      (then (return (i32.const 0))))
    (local.set $vx (global.get $gVx))
    (local.set $vy (global.get $gVy))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64)))
    (local.set $halfW (f64.mul (local.get $W) (f64.const 0.5)))
    (local.set $i (i32.const 0))
    (loop $bottles
      (local.set $off (i32.shl (local.get $i) (i32.const 3)))
      (if (i32.eq (i32.load8_u (i32.add (i32.const 104960) (local.get $i))) (i32.const 0))
        (then
          (local.set $k (i32.const 0))
          (loop $substeps
            (local.set $prevTs0 (f64.load (i32.add (i32.const 512) (local.get $off))))
            (local.set $prevS (f64.load (i32.add (i32.const 4608) (local.get $off))))
            (local.set $prevU (f64.load (i32.add (i32.const 8704) (local.get $off))))
            (if (i32.eqz (call $writeClampedPos
                  (local.get $prevTs0)
                  (f64.add (local.get $prevS) (f64.mul (local.get $vx) (local.get $hDt)))
                  (f64.add (local.get $prevU) (f64.mul (local.get $vy) (local.get $hDt)))
                  (local.get $surfM) (local.get $tiles) (local.get $halfW)
                  (i32.add (i32.const 512) (local.get $off))
                  (i32.add (i32.const 4608) (local.get $off))
                  (i32.add (i32.const 8704) (local.get $off))))
              (then
                (i32.store8 (i32.add (i32.const 104960) (local.get $i)) (i32.const 2)))
              (else
                (local.set $ds (call $deltaPosS
                  (local.get $prevTs0) (local.get $prevS)
                  (f64.load (i32.add (i32.const 512) (local.get $off)))
                  (f64.load (i32.add (i32.const 4608) (local.get $off)))
                  (local.get $C) (local.get $tiles)))
                (local.set $du (f64.sub
                  (f64.load (i32.add (i32.const 8704) (local.get $off)))
                  (local.get $prevU)))
                (call $addTraveled (i32.add (i32.const 16896) (local.get $off)) (call $hypot (local.get $ds) (local.get $du)))
                (if (call $isFinite (local.get $surfM))
                  (then (f64.store (i32.add (i32.const 12800) (local.get $off)) (local.get $surfM))))
                (call $advLastSimS (i32.add (i32.const 20992) (local.get $off)) (local.get $hDt))))
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br_if $substeps (i32.lt_s (local.get $k) (local.get $steps))))))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $bottles (i32.lt_s (local.get $i) (local.get $count))))
    (local.get $count)
  )
)
