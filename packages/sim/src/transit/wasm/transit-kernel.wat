;; Zero-import f64x2 SIMD WAT/WASM kernel for sim/transit station spatial discovery & compressed-ride kinematics.
;; Memory layout (3 pages = 196,608 bytes, max items = 1024):
;;   0      .. 8191   : surfTs0[1024] / inFracs[1024] f64
;;   8192   .. 16383  : surfS[1024] f64
;;   16384  .. 24575  : surfU[1024] f64
;;   24576  .. 32767  : surfH[1024] f64
;;   32768  .. 40959  : vaultTs0[1024] f64
;;   40960  .. 49151  : vaultS[1024] f64
;;   49152  .. 57343  : vaultU[1024] f64
;;   57344  .. 65535  : vaultH[1024] f64
;;   65536  .. 69631  : inFlags[1024] i32 (-1=invalid, bits 0..1 kind: 1=surfHub 2=rim 3=undercroft, bit 2=discovered)
;;   73728  .. 77823  : outFlags[1024] i32 (0=none, 1=surface-unlock, 2=undercroft-unlock)
;;   77824  .. 86015  : outTs0[1024] f64
;;   86016  .. 94207  : outS[1024] f64
;;   94208  .. 102399 : outU[1024] f64
;;   102400 .. 110591 : outH[1024] f64
;;   110592 .. 118783 : outYaw[1024] f64
;;   118784 .. 126975 : outPitch[1024] f64
;;   126976 .. 135167 : outPhysSpeed[1024] f64
;;   135168 .. 143359 : outEffG[1024] f64
;;   143360 .. 143487 : outScalars[16] f64 ([0]=bestDist, [1..12]=evalRideStep results)
(module
  (memory (export "mem") 3 3)

  (func $clampUnit2 (param $x v128) (result v128)
    (local $fin v128)
    (local.set $fin (f64x2.lt (f64x2.abs (local.get $x)) (f64x2.splat (f64.const inf))))
    (f64x2.min (f64x2.splat (f64.const 1.0))
      (f64x2.max (f64x2.splat (f64.const 0.0)) (v128.and (local.get $x) (local.get $fin))))
  )

  ;; Truncated remainder matching JS `%` for finite inputs, m > 0.
  (func $truncRem2 (param $x v128) (param $m v128) (result v128)
    (f64x2.sub (local.get $x) (f64x2.mul (local.get $m) (f64x2.trunc (f64x2.div (local.get $x) (local.get $m)))))
  )

  ;; Mathematical modulo in [0, m) matching `@arcward/core` floorMod.
  (func $floorMod2 (param $x v128) (param $m v128) (result v128)
    (local $r v128) (local $z v128)
    (local.set $z (f64x2.splat (f64.const 0.0)))
    (local.set $r (f64x2.sub (local.get $x) (f64x2.mul (local.get $m) (f64x2.floor (f64x2.div (local.get $x) (local.get $m))))))
    (local.set $r (v128.andnot (local.get $r) (v128.or (f64x2.ge (local.get $r) (local.get $m)) (f64x2.eq (local.get $r) (local.get $z)))))
    (local.set $r (f64x2.add (local.get $r) (v128.and (local.get $m) (f64x2.lt (local.get $r) (local.get $z)))))
    (v128.andnot (local.get $r) (v128.or (f64x2.ge (local.get $r) (local.get $m)) (f64x2.eq (local.get $r) (local.get $z))))
  )

  ;; Paired 2-lane `@arcward/core` deltaPosS(a, b, C) across seam wraps & Great rings.
  (func $deltaPosS2
    (param $aTs0 v128) (param $aS v128) (param $bTs0 v128) (param $bS v128) (param $C v128)
    (result v128)
    (local $tiles v128) (local $halfT v128) (local $dt v128) (local $d v128) (local $halfC v128)
    (local.set $tiles (f64x2.div (local.get $C) (f64x2.splat (f64.const 64.0))))
    (local.set $dt (call $truncRem2 (f64x2.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $halfT (f64x2.mul (local.get $tiles) (f64x2.splat (f64.const 0.5))))
    (local.set $dt (f64x2.sub (local.get $dt) (v128.and (f64x2.gt (local.get $dt) (local.get $halfT)) (local.get $tiles))))
    (local.set $dt (f64x2.add (local.get $dt) (v128.and (f64x2.lt (local.get $dt) (f64x2.neg (local.get $halfT))) (local.get $tiles))))
    (local.set $d
      (call $truncRem2
        (f64x2.add (f64x2.mul (local.get $dt) (f64x2.splat (f64.const 64.0))) (f64x2.sub (local.get $bS) (local.get $aS)))
        (local.get $C)
      )
    )
    (local.set $halfC (f64x2.mul (local.get $C) (f64x2.splat (f64.const 0.5))))
    (local.set $d (f64x2.sub (local.get $d) (v128.and (f64x2.gt (local.get $d) (local.get $halfC)) (local.get $C))))
    (local.set $d (f64x2.add (local.get $d) (v128.and (f64x2.le (local.get $d) (f64x2.neg (local.get $halfC))) (local.get $C))))
    (f64x2.add (local.get $d) (f64x2.splat (f64.const 0.0)))
  )

  (func $deltaPosS (export "deltaPosS")
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64)
    (result f64)
    (f64x2.extract_lane 0
      (call $deltaPosS2
        (f64x2.splat (local.get $aTs0)) (f64x2.splat (local.get $aS))
        (f64x2.splat (local.get $bTs0)) (f64x2.splat (local.get $bS))
        (f64x2.splat (local.get $C))
      )
    )
  )

  ;; Overflow-safe 2-lane 3D Euclidean norm in f64x2.
  (func $hypot3_2 (param $x v128) (param $y v128) (param $z v128) (result v128)
    (local $ax v128) (local $ay v128) (local $az v128)
    (local $m v128) (local $fin v128) (local $nz v128) (local $safeM v128) (local $inv v128) (local $res v128)
    (local.set $ax (f64x2.abs (local.get $x)))
    (local.set $ay (f64x2.abs (local.get $y)))
    (local.set $az (f64x2.abs (local.get $z)))
    (local.set $m (f64x2.max (local.get $ax) (f64x2.max (local.get $ay) (local.get $az))))
    (local.set $fin (f64x2.lt (local.get $m) (f64x2.splat (f64.const inf))))
    (local.set $nz (f64x2.gt (local.get $m) (f64x2.splat (f64.const 0.0))))
    (local.set $safeM (v128.bitselect (local.get $m) (f64x2.splat (f64.const 1.0)) (v128.and (local.get $fin) (local.get $nz))))
    (local.set $inv (f64x2.div (f64x2.splat (f64.const 1.0)) (local.get $safeM)))
    (local.set $ax (f64x2.mul (local.get $ax) (local.get $inv)))
    (local.set $ay (f64x2.mul (local.get $ay) (local.get $inv)))
    (local.set $az (f64x2.mul (local.get $az) (local.get $inv)))
    (local.set $res
      (f64x2.mul (local.get $safeM)
        (f64x2.sqrt
          (f64x2.add (f64x2.mul (local.get $ax) (local.get $ax))
            (f64x2.add (f64x2.mul (local.get $ay) (local.get $ay)) (f64x2.mul (local.get $az) (local.get $az)))
          )
        )
      )
    )
    (v128.bitselect (v128.and (local.get $res) (local.get $nz)) (f64x2.splat (f64.const inf)) (local.get $fin))
  )

  ;; Branchless 2-lane f64x2 atan2(y, x) via pi/12 reduction + degree-17 Horner odd Taylor series (< 1e-12 err).
  (func $atan2_2 (param $y v128) (param $x v128) (result v128)
    (local $zero v128) (local $ax v128) (local $ay v128) (local $bothZero v128) (local $swap v128)
    (local $num v128) (local $den v128) (local $u v128) (local $shift v128)
    (local $z v128) (local $z2 v128) (local $a v128) (local $base v128)
    (local.set $zero (f64x2.splat (f64.const 0.0)))
    (local.set $bothZero (v128.and (f64x2.eq (local.get $x) (local.get $zero)) (f64x2.eq (local.get $y) (local.get $zero))))
    (local.set $ax (f64x2.abs (local.get $x)))
    (local.set $ay (f64x2.abs (local.get $y)))
    (local.set $swap (f64x2.gt (local.get $ay) (local.get $ax)))
    (local.set $num (v128.bitselect (local.get $ax) (local.get $ay) (local.get $swap)))
    (local.set $den (v128.bitselect (local.get $ay) (local.get $ax) (local.get $swap)))
    (local.set $u (f64x2.div (local.get $num) (v128.bitselect (local.get $den) (f64x2.splat (f64.const 1.0)) (f64x2.gt (local.get $den) (local.get $zero)))))
    (local.set $shift (f64x2.gt (local.get $u) (f64x2.splat (f64.const 0.2679491924311227))))
    (local.set $z
      (v128.bitselect
        (f64x2.div
          (f64x2.sub (f64x2.mul (local.get $u) (f64x2.splat (f64.const 1.7320508075688772))) (f64x2.splat (f64.const 1.0)))
          (f64x2.add (local.get $u) (f64x2.splat (f64.const 1.7320508075688772)))
        )
        (local.get $u)
        (local.get $shift)
      )
    )
    (local.set $base (v128.and (f64x2.splat (f64.const 0.5235987755982989)) (local.get $shift)))
    (local.set $z2 (f64x2.mul (local.get $z) (local.get $z)))
    (local.set $a (f64x2.splat (f64.const 0.058823529411764705)))
    (local.set $a (f64x2.sub (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.06666666666666667))))
    (local.set $a (f64x2.add (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.07692307692307693))))
    (local.set $a (f64x2.sub (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.09090909090909091))))
    (local.set $a (f64x2.add (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.1111111111111111))))
    (local.set $a (f64x2.sub (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.14285714285714285))))
    (local.set $a (f64x2.add (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.2))))
    (local.set $a (f64x2.sub (f64x2.mul (local.get $a) (local.get $z2)) (f64x2.splat (f64.const 0.3333333333333333))))
    (local.set $a (f64x2.add (local.get $base) (f64x2.mul (local.get $z) (f64x2.add (f64x2.splat (f64.const 1.0)) (f64x2.mul (local.get $a) (local.get $z2))))))
    (local.set $a (v128.bitselect (f64x2.sub (f64x2.splat (f64.const 1.5707963267948966)) (local.get $a)) (local.get $a) (local.get $swap)))
    (local.set $a (v128.bitselect (f64x2.sub (f64x2.splat (f64.const 3.141592653589793)) (local.get $a)) (local.get $a) (f64x2.lt (local.get $x) (local.get $zero))))
    (local.set $a (v128.bitselect (f64x2.neg (local.get $a)) (local.get $a) (f64x2.lt (local.get $y) (local.get $zero))))
    (v128.andnot (local.get $a) (local.get $bothZero))
  )

  (func $wrapAngle2 (param $a v128) (result v128)
    (local $fin v128) (local $twoPi v128) (local $pi v128) (local $r v128)
    (local.set $fin (f64x2.lt (f64x2.abs (local.get $a)) (f64x2.splat (f64.const inf))))
    (local.set $pi (f64x2.splat (f64.const 3.141592653589793)))
    (local.set $twoPi (f64x2.splat (f64.const 6.283185307179586)))
    (local.set $r (call $truncRem2 (f64x2.add (local.get $a) (local.get $pi)) (local.get $twoPi)))
    (local.set $r (f64x2.add (local.get $r) (v128.and (local.get $twoPi) (f64x2.le (local.get $r) (f64x2.splat (f64.const 0.0))))))
    (v128.and (f64x2.sub (local.get $r) (local.get $pi)) (local.get $fin))
  )

  (func $smootherstep2 (param $t v128) (result v128)
    (local $c v128)
    (local.set $c (call $clampUnit2 (local.get $t)))
    (f64x2.mul (f64x2.mul (local.get $c) (f64x2.mul (local.get $c) (local.get $c)))
      (f64x2.add (f64x2.mul (local.get $c) (f64x2.sub (f64x2.mul (local.get $c) (f64x2.splat (f64.const 6.0))) (f64x2.splat (f64.const 15.0)))) (f64x2.splat (f64.const 10.0)))
    )
  )

  (func $smootherstepDeriv2 (param $t v128) (result v128)
    (local $c v128) (local $inv v128)
    (local.set $c (call $clampUnit2 (local.get $t)))
    (local.set $inv (f64x2.sub (f64x2.splat (f64.const 1.0)) (local.get $c)))
    (f64x2.mul (f64x2.splat (f64.const 30.0)) (f64x2.mul (f64x2.mul (local.get $c) (local.get $c)) (f64x2.mul (local.get $inv) (local.get $inv))))
  )

  ;; Batch station proximity scan & discovery mask evaluation. Returns bestIdx or -1.
  ;; Pairs [surf, vault] per station into f64x2 for SIMD deltaPosS2 + hypot3_2.
  ;; Writes bestDist -> outScalars[0] (143360) and per-station outFlags[i] (73728).
  (func (export "scanStations")
    (param $count i32)
    (param $vTs0 f64) (param $vS f64) (param $vU f64) (param $vH f64)
    (param $C f64) (param $surfR f64) (param $rimR f64) (param $underR f64)
    (result i32)
    (local $i i32) (local $off8 i32) (local $off4 i32) (local $flag i32) (local $kind i32)
    (local $bestIdx i32) (local $bestDist f64)
    (local $dSurf f64) (local $dVault f64) (local $dBest f64) (local $uFlag i32)
    (local $vTs0_2 v128) (local $vS_2 v128) (local $vU_2 v128) (local $vH_2 v128) (local $C_2 v128)
    (local $bTs0_2 v128) (local $bS_2 v128) (local $bU_2 v128) (local $bH_2 v128)
    (local $ds2 v128) (local $d2 v128)

    (local.set $bestIdx (i32.const -1))
    (local.set $bestDist (f64.const inf))
    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (f64.le (local.get $C) (f64.const 0.0)))
      (then
        (f64.store (i32.const 143360) (f64.const inf))
        (return (i32.const -1))
      )
    )
    (if (i32.gt_s (local.get $count) (i32.const 1024)) (then (local.set $count (i32.const 1024))))

    (local.set $vTs0_2 (f64x2.splat (local.get $vTs0)))
    (local.set $vS_2 (f64x2.splat (local.get $vS)))
    (local.set $vU_2 (f64x2.splat (local.get $vU)))
    (local.set $vH_2 (f64x2.splat (local.get $vH)))
    (local.set $C_2 (f64x2.splat (local.get $C)))

    (local.set $i (i32.const 0))
    (loop $stLoop
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $flag (i32.load (i32.add (i32.const 65536) (local.get $off4))))
      (local.set $uFlag (i32.const 0))
      (if (i32.ge_s (local.get $flag) (i32.const 0))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $bTs0_2
            (v128.load64_lane 1 (i32.add (i32.const 32768) (local.get $off8))
              (v128.load64_zero (local.get $off8))
            )
          )
          (local.set $bS_2
            (v128.load64_lane 1 (i32.add (i32.const 40960) (local.get $off8))
              (v128.load64_zero (i32.add (i32.const 8192) (local.get $off8)))
            )
          )
          (local.set $bU_2
            (v128.load64_lane 1 (i32.add (i32.const 49152) (local.get $off8))
              (v128.load64_zero (i32.add (i32.const 16384) (local.get $off8)))
            )
          )
          (local.set $bH_2
            (v128.load64_lane 1 (i32.add (i32.const 57344) (local.get $off8))
              (v128.load64_zero (i32.add (i32.const 24576) (local.get $off8)))
            )
          )
          (local.set $ds2 (call $deltaPosS2 (local.get $vTs0_2) (local.get $vS_2) (local.get $bTs0_2) (local.get $bS_2) (local.get $C_2)))
          (local.set $d2
            (call $hypot3_2
              (local.get $ds2)
              (f64x2.sub (local.get $bU_2) (local.get $vU_2))
              (f64x2.sub (local.get $bH_2) (local.get $vH_2))
            )
          )
          (local.set $dSurf (f64x2.extract_lane 0 (local.get $d2)))
          (local.set $dVault (f64x2.extract_lane 1 (local.get $d2)))
          (local.set $dBest (f64.min (local.get $dSurf) (local.get $dVault)))
          (if (f64.lt (local.get $dBest) (local.get $bestDist))
            (then
              (local.set $bestDist (local.get $dBest))
              (local.set $bestIdx (local.get $i))
            )
          )
          (if (i32.eqz (i32.and (local.get $flag) (i32.const 4)))
            (then
              (local.set $kind (i32.and (local.get $flag) (i32.const 3)))
              (if (i32.and (i32.eq (local.get $kind) (i32.const 1)) (f64.le (local.get $dBest) (local.get $surfR)))
                (then (local.set $uFlag (i32.const 1)))
                (else
                  (if (i32.and (i32.eq (local.get $kind) (i32.const 2)) (f64.le (local.get $dBest) (local.get $rimR)))
                    (then (local.set $uFlag (i32.const 1)))
                    (else
                      (if (i32.and (i32.eq (local.get $kind) (i32.const 3)) (f64.le (local.get $dVault) (local.get $underR)))
                        (then (local.set $uFlag (i32.const 2)))
                      )
                    )
                  )
                )
              )
            )
          )
        )
      )
      (i32.store (i32.add (i32.const 73728) (local.get $off4)) (local.get $uFlag))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $stLoop (i32.lt_s (local.get $i) (local.get $count)))
    )
    (f64.store (i32.const 143360) (local.get $bestDist))
    (local.get $bestIdx)
  )

  ;; Paired 2-sample ride kinematics evaluation in f64x2.
  ;; writeMode: 0=store 2 lanes to SoA[idx..idx+1], 1=store lane 0 to SoA[idx], 2=store lane 0 to outScalars[1..12].
  (func $evalRideAt2
    (param $safeFromS f64) (param $safeFromU f64) (param $ds f64) (param $du f64)
    (param $startH f64) (param $endH f64) (param $cruiseFromH f64) (param $cruiseToH f64)
    (param $C f64) (param $halfW f64) (param $tiles f64)
    (param $isRimHop i32) (param $dirCode i32)
    (param $radiusM f64) (param $spinOmega f64) (param $pitchLimit f64) (param $hopDur f64)
    (param $hopFracs2 v128) (param $yawIdle f64) (param $idx i32) (param $writeMode i32)
    (local $f v128) (local $ease v128) (local $dEase v128)
    (local $curAbsS v128) (local $ts0 v128) (local $s v128) (local $curU v128)
    (local $ge64 v128) (local $lt16 v128) (local $gt84 v128)
    (local $k v128) (local $sk v128) (local $dsk v128) (local $curH v128) (local $dhDeriv v128)
    (local $curH_1 v128) (local $dh_1 v128) (local $curH_2 v128) (local $dh_2 v128) (local $curH_m v128) (local $dh_m v128)
    (local $vS v128) (local $vU v128) (local $horiz v128) (local $gt1e4 v128)
    (local $yaw v128) (local $pitch v128)
    (local $rEff v128) (local $spinSpeed v128) (local $ramp v128) (local $bell v128) (local $physSpeed v128)
    (local $lt25 v128) (local $gt75 v128)
    (local $vTotal v128) (local $denom v128) (local $v2 v128) (local $effG v128) (local $visSpeed v128)
    (local $off8 i32)

    (local.set $f (call $clampUnit2 (local.get $hopFracs2)))
    (local.set $ease (call $smootherstep2 (local.get $f)))
    (local.set $dEase (call $smootherstepDeriv2 (local.get $f)))
    (local.set $curAbsS
      (call $floorMod2
        (f64x2.add (f64x2.splat (local.get $safeFromS)) (f64x2.mul (f64x2.splat (local.get $ds)) (local.get $ease)))
        (f64x2.splat (local.get $C))
      )
    )

    ;; wrapPos(outPos, C) exact tile split
    (local.set $ts0 (f64x2.floor (f64x2.div (local.get $curAbsS) (f64x2.splat (f64.const 64.0)))))
    (local.set $s (f64x2.sub (local.get $curAbsS) (f64x2.mul (local.get $ts0) (f64x2.splat (f64.const 64.0)))))
    (local.set $ge64 (f64x2.ge (local.get $s) (f64x2.splat (f64.const 64.0))))
    (local.set $ts0 (f64x2.add (local.get $ts0) (v128.and (f64x2.splat (f64.const 1.0)) (local.get $ge64))))
    (local.set $s (v128.andnot (local.get $s) (v128.or (local.get $ge64) (f64x2.lt (local.get $s) (f64x2.splat (f64.const 0.0))))))
    (local.set $ts0 (call $floorMod2 (local.get $ts0) (f64x2.splat (local.get $tiles))))
    (local.set $curU
      (f64x2.min (f64x2.splat (local.get $halfW))
        (f64x2.max (f64x2.neg (f64x2.splat (local.get $halfW)))
          (f64x2.add (f64x2.splat (local.get $safeFromU)) (f64x2.mul (f64x2.splat (local.get $du)) (local.get $ease)))
        )
      )
    )

    ;; Vertical profile: descent [0..0.16], cruise [0.16..0.84], ascent [0.84..1.0].
    (local.set $lt16 (f64x2.lt (local.get $f) (f64x2.splat (f64.const 0.16))))
    (local.set $gt84 (f64x2.gt (local.get $f) (f64x2.splat (f64.const 0.84))))
    (local.set $k (f64x2.div (f64x2.sub (local.get $f) (f64x2.splat (f64.const 0.16))) (f64x2.splat (f64.const 0.68))))
    (local.set $curH (f64x2.add (f64x2.splat (local.get $cruiseFromH)) (f64x2.mul (f64x2.splat (f64.sub (local.get $cruiseToH) (local.get $cruiseFromH))) (local.get $k))))
    (local.set $dhDeriv (f64x2.splat (f64.div (f64.sub (local.get $cruiseToH) (local.get $cruiseFromH)) (f64.const 0.68))))
    (if (v128.any_true (v128.or (local.get $lt16) (local.get $gt84)))
      (then
        (local.set $k
          (v128.bitselect
            (f64x2.div (local.get $f) (f64x2.splat (f64.const 0.16)))
            (f64x2.div (f64x2.sub (local.get $f) (f64x2.splat (f64.const 0.84))) (f64x2.splat (f64.const 0.16)))
            (local.get $lt16)
          )
        )
        (local.set $sk (call $smootherstep2 (local.get $k)))
        (local.set $dsk (call $smootherstepDeriv2 (local.get $k)))
        (local.set $curH_1 (f64x2.add (f64x2.splat (local.get $startH)) (f64x2.mul (f64x2.splat (f64.sub (local.get $cruiseFromH) (local.get $startH))) (local.get $sk))))
        (local.set $dh_1 (f64x2.div (f64x2.mul (f64x2.splat (f64.sub (local.get $cruiseFromH) (local.get $startH))) (local.get $dsk)) (f64x2.splat (f64.const 0.16))))
        (local.set $curH_2 (f64x2.add (f64x2.splat (local.get $cruiseToH)) (f64x2.mul (f64x2.splat (f64.sub (local.get $endH) (local.get $cruiseToH))) (local.get $sk))))
        (local.set $dh_2 (f64x2.div (f64x2.mul (f64x2.splat (f64.sub (local.get $endH) (local.get $cruiseToH))) (local.get $dsk)) (f64x2.splat (f64.const 0.16))))
        (local.set $curH (v128.bitselect (local.get $curH_1) (v128.bitselect (local.get $curH_2) (local.get $curH) (local.get $gt84)) (local.get $lt16)))
        (local.set $dhDeriv (v128.bitselect (local.get $dh_1) (v128.bitselect (local.get $dh_2) (local.get $dhDeriv) (local.get $gt84)) (local.get $lt16)))
      )
    )

    ;; Look angles (yaw, pitch)
    (local.set $vS (f64x2.mul (f64x2.splat (local.get $ds)) (local.get $dEase)))
    (local.set $vU (f64x2.mul (f64x2.splat (local.get $du)) (local.get $dEase)))
    (local.set $horiz (call $hypot3_2 (local.get $vS) (local.get $vU) (f64x2.splat (f64.const 0.0))))
    (local.set $gt1e4 (f64x2.gt (local.get $horiz) (f64x2.splat (f64.const 1e-4))))
    (local.set $yaw
      (v128.bitselect
        (call $wrapAngle2 (call $atan2_2 (local.get $vU) (local.get $vS)))
        (f64x2.splat (local.get $yawIdle))
        (local.get $gt1e4)
      )
    )
    (local.set $pitch
      (v128.and
        (f64x2.min (f64x2.splat (local.get $pitchLimit))
          (f64x2.max (f64x2.neg (f64x2.splat (local.get $pitchLimit)))
            (f64x2.mul (call $atan2_2 (local.get $dhDeriv) (local.get $horiz)) (f64x2.splat (f64.const 0.65)))
          )
        )
        (local.get $gt1e4)
      )
    )

    ;; Physical carriage speed & effectiveG
    (local.set $rEff (f64x2.max (f64x2.splat (f64.const 1.0)) (f64x2.sub (f64x2.splat (local.get $radiusM)) (local.get $curH))))
    (local.set $spinSpeed (f64x2.mul (f64x2.splat (local.get $spinOmega)) (local.get $rEff)))
    (local.set $physSpeed (f64x2.splat (f64.const 0.0)))
    (if (local.get $isRimHop)
      (then
        (local.set $lt25 (f64x2.lt (local.get $f) (f64x2.splat (f64.const 0.25))))
        (local.set $gt75 (f64x2.gt (local.get $f) (f64x2.splat (f64.const 0.75))))
        (local.set $ramp (f64x2.splat (f64.const 1.0)))
        (if (v128.any_true (v128.or (local.get $lt25) (local.get $gt75)))
          (then
            (local.set $ramp
              (v128.bitselect
                (call $smootherstep2
                  (v128.bitselect
                    (f64x2.div (local.get $f) (f64x2.splat (f64.const 0.25)))
                    (f64x2.div (f64x2.sub (f64x2.splat (f64.const 1.0)) (local.get $f)) (f64x2.splat (f64.const 0.25)))
                    (local.get $lt25)
                  )
                )
                (local.get $ramp)
                (v128.or (local.get $lt25) (local.get $gt75))
              )
            )
          )
        )
        (if (i32.lt_s (local.get $dirCode) (i32.const 0))
          (then (local.set $physSpeed (f64x2.mul (f64x2.neg (local.get $spinSpeed)) (local.get $ramp))))
          (else
            (if (i32.gt_s (local.get $dirCode) (i32.const 0))
              (then (local.set $physSpeed (f64x2.mul (f64x2.mul (local.get $spinSpeed) (f64x2.splat (f64.const 0.5))) (local.get $ramp))))
            )
          )
        )
      )
      (else
        (local.set $bell
          (call $smootherstep2
            (v128.bitselect
              (f64x2.mul (local.get $f) (f64x2.splat (f64.const 2.0)))
              (f64x2.mul (f64x2.sub (f64x2.splat (f64.const 1.0)) (local.get $f)) (f64x2.splat (f64.const 2.0)))
              (f64x2.lt (local.get $f) (f64x2.splat (f64.const 0.5)))
            )
          )
        )
        (if (i32.ne (local.get $dirCode) (i32.const 0))
          (then
            (local.set $physSpeed (f64x2.mul (f64x2.min (f64x2.splat (f64.const 10000.0)) (f64x2.mul (local.get $spinSpeed) (f64x2.splat (f64.const 0.35)))) (local.get $bell)))
            (if (i32.lt_s (local.get $dirCode) (i32.const 0))
              (then (local.set $physSpeed (f64x2.neg (local.get $physSpeed))))
            )
          )
        )
      )
    )

    (local.set $vTotal (f64x2.add (local.get $spinSpeed) (local.get $physSpeed)))
    (local.set $denom (f64x2.mul (local.get $rEff) (f64x2.splat (f64.const 9.80665))))
    (local.set $v2 (f64x2.mul (local.get $vTotal) (local.get $vTotal)))
    (local.set $effG
      (v128.and
        (v128.bitselect
          (f64x2.div (local.get $v2) (local.get $denom))
          (f64x2.mul (f64x2.div (local.get $vTotal) (local.get $denom)) (local.get $vTotal))
          (f64x2.lt (local.get $v2) (f64x2.splat (f64.const inf)))
        )
        (v128.and
          (f64x2.lt (f64x2.abs (local.get $vTotal)) (f64x2.splat (f64.const inf)))
          (f64x2.gt (local.get $denom) (f64x2.splat (f64.const 0.0)))
        )
      )
    )
    (local.set $visSpeed
      (if (result v128) (f64.gt (local.get $hopDur) (f64.const 0.0))
        (then (f64x2.div (local.get $horiz) (f64x2.splat (local.get $hopDur))))
        (else (f64x2.splat (f64.const 0.0)))
      )
    )

    (if (i32.eq (local.get $writeMode) (i32.const 2))
      (then
        (f64.store (i32.const 143368) (f64x2.extract_lane 0 (local.get $ts0)))
        (f64.store (i32.const 143376) (f64x2.extract_lane 0 (local.get $s)))
        (f64.store (i32.const 143384) (f64x2.extract_lane 0 (local.get $curU)))
        (f64.store (i32.const 143392) (f64x2.extract_lane 0 (local.get $curH)))
        (f64.store (i32.const 143400) (f64x2.extract_lane 0 (local.get $yaw)))
        (f64.store (i32.const 143408) (f64x2.extract_lane 0 (local.get $pitch)))
        (f64.store (i32.const 143416) (f64x2.extract_lane 0 (local.get $dEase)))
        (f64.store (i32.const 143424) (f64x2.extract_lane 0 (local.get $physSpeed)))
        (f64.store (i32.const 143432) (f64x2.extract_lane 0 (local.get $effG)))
        (f64.store (i32.const 143440) (f64x2.extract_lane 0 (local.get $visSpeed)))
        (f64.store (i32.const 143448) (local.get $ds))
        (f64.store (i32.const 143456) (local.get $du))
      )
      (else
        (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
        (if (local.get $writeMode)
          (then
            (f64.store (i32.add (i32.const 77824) (local.get $off8)) (f64x2.extract_lane 0 (local.get $ts0)))
            (f64.store (i32.add (i32.const 86016) (local.get $off8)) (f64x2.extract_lane 0 (local.get $s)))
            (f64.store (i32.add (i32.const 94208) (local.get $off8)) (f64x2.extract_lane 0 (local.get $curU)))
            (f64.store (i32.add (i32.const 102400) (local.get $off8)) (f64x2.extract_lane 0 (local.get $curH)))
            (f64.store (i32.add (i32.const 110592) (local.get $off8)) (f64x2.extract_lane 0 (local.get $yaw)))
            (f64.store (i32.add (i32.const 118784) (local.get $off8)) (f64x2.extract_lane 0 (local.get $pitch)))
            (f64.store (i32.add (i32.const 126976) (local.get $off8)) (f64x2.extract_lane 0 (local.get $physSpeed)))
            (f64.store (i32.add (i32.const 135168) (local.get $off8)) (f64x2.extract_lane 0 (local.get $effG)))
          )
          (else
            (v128.store (i32.add (i32.const 77824) (local.get $off8)) (local.get $ts0))
            (v128.store (i32.add (i32.const 86016) (local.get $off8)) (local.get $s))
            (v128.store (i32.add (i32.const 94208) (local.get $off8)) (local.get $curU))
            (v128.store (i32.add (i32.const 102400) (local.get $off8)) (local.get $curH))
            (v128.store (i32.add (i32.const 110592) (local.get $off8)) (local.get $yaw))
            (v128.store (i32.add (i32.const 118784) (local.get $off8)) (local.get $pitch))
            (v128.store (i32.add (i32.const 126976) (local.get $off8)) (local.get $physSpeed))
            (v128.store (i32.add (i32.const 135168) (local.get $off8)) (local.get $effG))
          )
        )
      )
    )
  )

  ;; Single-point or batch compressed ride kinematics evaluator (`count <= 0` writes outScalars[1..12];
  ;; `count > 0` loops over inFracs[0..count-1] 2 lanes at a time in f64x2 writing SoA output arrays).
  (func (export "evalRideSamples")
    (param $count i32)
    (param $fromTs0 f64) (param $fromS f64) (param $fromU f64) (param $fromSurfH f64) (param $fromVaultH f64)
    (param $toTs0 f64) (param $toS f64) (param $toU f64) (param $toSurfH f64) (param $toVaultH f64)
    (param $C f64) (param $halfW f64) (param $isRimHop i32) (param $eyeHeightM f64)
    (param $radiusM f64) (param $spinOmega f64) (param $pitchLimit f64) (param $hopDur f64)
    (param $singleFrac f64)
    (local $safeFromU f64) (local $safeToU f64) (local $du f64) (local $ds f64)
    (local $safeFromS f64) (local $tiles f64)
    (local $startH f64) (local $endH f64) (local $clr f64) (local $cruiseFromH f64) (local $cruiseToH f64)
    (local $yawIdle f64) (local $dirCode i32) (local $i i32)

    (local.set $safeFromU (f64.min (local.get $halfW) (f64.max (f64.neg (local.get $halfW)) (local.get $fromU))))
    (local.set $safeToU (f64.min (local.get $halfW) (f64.max (f64.neg (local.get $halfW)) (local.get $toU))))
    (local.set $du (f64.sub (local.get $safeToU) (local.get $safeFromU)))
    (local.set $ds (call $deltaPosS (local.get $fromTs0) (local.get $fromS) (local.get $toTs0) (local.get $toS) (local.get $C)))
    (local.set $safeFromS
      (f64x2.extract_lane 0
        (call $floorMod2
          (f64x2.splat (f64.add (f64.mul (local.get $fromTs0) (f64.const 64.0)) (local.get $fromS)))
          (f64x2.splat (local.get $C))
        )
      )
    )
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $startH (f64.add (local.get $fromSurfH) (local.get $eyeHeightM)))
    (local.set $endH (f64.add (local.get $toSurfH) (local.get $eyeHeightM)))
    (local.set $clr (select (f64.const 3.2) (f64.const 2.5) (local.get $isRimHop)))
    (local.set $cruiseFromH (f64.add (local.get $fromVaultH) (local.get $clr)))
    (local.set $cruiseToH (f64.add (local.get $toVaultH) (local.get $clr)))
    (local.set $yawIdle
      (if (result f64) (i32.and (f64.eq (local.get $ds) (f64.const 0.0)) (f64.eq (local.get $du) (f64.const 0.0)))
        (then (f64.const 0.0))
        (else (f64x2.extract_lane 0 (call $wrapAngle2 (call $atan2_2 (f64x2.splat (local.get $du)) (f64x2.splat (local.get $ds))))))
      )
    )
    (local.set $dirCode
      (if (result i32) (f64.lt (f64.abs (local.get $ds)) (f64.mul (f64.abs (local.get $du)) (f64.const 0.25)))
        (then (i32.const 0))
        (else (select (i32.const 1) (i32.const -1) (f64.ge (local.get $ds) (f64.const 0.0))))
      )
    )

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then
        (call $evalRideAt2
          (local.get $safeFromS) (local.get $safeFromU) (local.get $ds) (local.get $du)
          (local.get $startH) (local.get $endH) (local.get $cruiseFromH) (local.get $cruiseToH)
          (local.get $C) (local.get $halfW) (local.get $tiles)
          (local.get $isRimHop) (local.get $dirCode)
          (local.get $radiusM) (local.get $spinOmega) (local.get $pitchLimit) (local.get $hopDur)
          (f64x2.splat (local.get $singleFrac)) (local.get $yawIdle) (i32.const 0) (i32.const 2)
        )
        (return)
      )
    )

    (if (i32.gt_s (local.get $count) (i32.const 1024)) (then (local.set $count (i32.const 1024))))
    (local.set $i (i32.const 0))
    (loop $batchLoop
      (if (i32.lt_s (i32.add (local.get $i) (i32.const 1)) (local.get $count))
        (then
          (call $evalRideAt2
            (local.get $safeFromS) (local.get $safeFromU) (local.get $ds) (local.get $du)
            (local.get $startH) (local.get $endH) (local.get $cruiseFromH) (local.get $cruiseToH)
            (local.get $C) (local.get $halfW) (local.get $tiles)
            (local.get $isRimHop) (local.get $dirCode)
            (local.get $radiusM) (local.get $spinOmega) (local.get $pitchLimit) (local.get $hopDur)
            (v128.load (i32.shl (local.get $i) (i32.const 3)))
            (local.get $yawIdle) (local.get $i) (i32.const 0)
          )
          (local.set $i (i32.add (local.get $i) (i32.const 2)))
        )
        (else
          (call $evalRideAt2
            (local.get $safeFromS) (local.get $safeFromU) (local.get $ds) (local.get $du)
            (local.get $startH) (local.get $endH) (local.get $cruiseFromH) (local.get $cruiseToH)
            (local.get $C) (local.get $halfW) (local.get $tiles)
            (local.get $isRimHop) (local.get $dirCode)
            (local.get $radiusM) (local.get $spinOmega) (local.get $pitchLimit) (local.get $hopDur)
            (f64x2.splat (f64.load (i32.shl (local.get $i) (i32.const 3))))
            (local.get $yawIdle) (local.get $i) (i32.const 1)
          )
          (local.set $i (i32.add (local.get $i) (i32.const 1)))
        )
      )
      (br_if $batchLoop (i32.lt_s (local.get $i) (local.get $count)))
    )
  )
)
