;; Zero-import f64 WAT/WASM kernel for sim/transit station spatial discovery & compressed-ride kinematics.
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

  (func $isFinite (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $clamp (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (result f64) (f64.le (local.get $x) (local.get $lo))
      (then (local.get $lo))
      (else
        (if (result f64) (f64.ge (local.get $x) (local.get $hi))
          (then (local.get $hi))
          (else (local.get $x))
        )
      )
    )
  )

  (func $clampUnit (param $x f64) (result f64)
    (if (result f64) (i32.or (i32.eqz (call $isFinite (local.get $x))) (f64.le (local.get $x) (f64.const 0.0)))
      (then (f64.const 0.0))
      (else
        (if (result f64) (f64.ge (local.get $x) (f64.const 1.0))
          (then (f64.const 1.0))
          (else (local.get $x))
        )
      )
    )
  )

  ;; Truncated remainder matching JS `%` for finite inputs, m > 0.
  (func $truncRem (param $x f64) (param $m f64) (result f64)
    (f64.sub (local.get $x) (f64.mul (local.get $m) (f64.trunc (f64.div (local.get $x) (local.get $m)))))
  )

  ;; Mathematical modulo in [0, m) matching `@arcward/core` floorMod.
  (func $floorMod (param $x f64) (param $m f64) (result f64)
    (local $r f64)
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $m) (f64.floor (f64.div (local.get $x) (local.get $m))))))
    (if (i32.or (f64.ge (local.get $r) (local.get $m)) (f64.eq (local.get $r) (f64.const 0.0)))
      (then (return (f64.const 0.0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0.0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $m)))
        (if (i32.or (f64.ge (local.get $r) (local.get $m)) (f64.eq (local.get $r) (f64.const 0.0)))
          (then (return (f64.const 0.0)))
        )
      )
    )
    (local.get $r)
  )

  ;; Exact `@arcward/core` deltaPosS(a, b, C) across seam wraps & Great rings.
  (func $deltaPosS (export "deltaPosS")
    (param $aTs0 f64) (param $aS f64) (param $bTs0 f64) (param $bS f64) (param $C f64)
    (result f64)
    (local $tiles f64)
    (local $halfT f64)
    (local $dt f64)
    (local $d f64)
    (local $halfC f64)
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $dt (call $truncRem (f64.sub (local.get $bTs0) (local.get $aTs0)) (local.get $tiles)))
    (local.set $halfT (f64.mul (local.get $tiles) (f64.const 0.5)))
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )
    (local.set $d
      (call $truncRem
        (f64.add (f64.mul (local.get $dt) (f64.const 64.0)) (f64.sub (local.get $bS) (local.get $aS)))
        (local.get $C)
      )
    )
    (local.set $halfC (f64.mul (local.get $C) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $C))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $C))))
        )
      )
    )
    (if (result f64) (f64.eq (local.get $d) (f64.const 0.0))
      (then (f64.const 0.0))
      (else (local.get $d))
    )
  )

  ;; Overflow-safe 3D Euclidean norm.
  (func $hypot3 (param $x f64) (param $y f64) (param $z f64) (result f64)
    (local $ax f64) (local $ay f64) (local $az f64) (local $m f64) (local $inv f64)
    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (local.set $az (f64.abs (local.get $z)))
    (local.set $m (f64.max (local.get $ax) (f64.max (local.get $ay) (local.get $az))))
    (if (f64.eq (local.get $m) (f64.const 0.0)) (then (return (f64.const 0.0))))
    (if (i32.eqz (call $isFinite (local.get $m))) (then (return (f64.const inf))))
    (local.set $inv (f64.div (f64.const 1.0) (local.get $m)))
    (local.set $ax (f64.mul (local.get $ax) (local.get $inv)))
    (local.set $ay (f64.mul (local.get $ay) (local.get $inv)))
    (local.set $az (f64.mul (local.get $az) (local.get $inv)))
    (f64.mul (local.get $m)
      (f64.sqrt
        (f64.add (f64.mul (local.get $ax) (local.get $ax))
          (f64.add (f64.mul (local.get $ay) (local.get $ay)) (f64.mul (local.get $az) (local.get $az)))
        )
      )
    )
  )

  ;; Pure f64 atan2(y, x) via pi/12 reduction + degree-17 Horner odd Taylor series (< 1e-12 err).
  (func $atan2 (param $y f64) (param $x f64) (result f64)
    (local $ax f64) (local $ay f64) (local $swap i32)
    (local $u f64) (local $z f64) (local $z2 f64) (local $a f64) (local $base f64)
    (if (i32.and (f64.eq (local.get $x) (f64.const 0.0)) (f64.eq (local.get $y) (f64.const 0.0)))
      (then (return (f64.const 0.0)))
    )
    (local.set $ax (f64.abs (local.get $x)))
    (local.set $ay (f64.abs (local.get $y)))
    (local.set $swap (f64.gt (local.get $ay) (local.get $ax)))
    (if (local.get $swap)
      (then (local.set $u (f64.div (local.get $ax) (local.get $ay))))
      (else (local.set $u (f64.div (local.get $ay) (local.get $ax))))
    )
    (local.set $z (local.get $u))
    (local.set $base (f64.const 0.0))
    (if (f64.gt (local.get $u) (f64.const 0.2679491924311227))
      (then
        (local.set $z
          (f64.div
            (f64.sub (f64.mul (local.get $u) (f64.const 1.7320508075688772)) (f64.const 1.0))
            (f64.add (local.get $u) (f64.const 1.7320508075688772))
          )
        )
        (local.set $base (f64.const 0.5235987755982989))
      )
    )
    (local.set $z2 (f64.mul (local.get $z) (local.get $z)))
    (local.set $a (f64.const 0.058823529411764705))
    (local.set $a (f64.sub (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.06666666666666667)))
    (local.set $a (f64.add (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.07692307692307693)))
    (local.set $a (f64.sub (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.09090909090909091)))
    (local.set $a (f64.add (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.1111111111111111)))
    (local.set $a (f64.sub (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.14285714285714285)))
    (local.set $a (f64.add (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.2)))
    (local.set $a (f64.sub (f64.mul (local.get $a) (local.get $z2)) (f64.const 0.3333333333333333)))
    (local.set $a (f64.add (local.get $base) (f64.mul (local.get $z) (f64.add (f64.const 1.0) (f64.mul (local.get $a) (local.get $z2))))))
    (if (local.get $swap)
      (then (local.set $a (f64.sub (f64.const 1.5707963267948966) (local.get $a))))
    )
    (if (f64.lt (local.get $x) (f64.const 0.0))
      (then (local.set $a (f64.sub (f64.const 3.141592653589793) (local.get $a))))
    )
    (if (f64.lt (local.get $y) (f64.const 0.0))
      (then (local.set $a (f64.neg (local.get $a))))
    )
    (local.get $a)
  )

  (func $wrapAngle (param $a f64) (result f64)
    (local $r f64)
    (if (i32.eqz (call $isFinite (local.get $a))) (then (return (f64.const 0.0))))
    (local.set $r (call $truncRem (f64.add (local.get $a) (f64.const 3.141592653589793)) (f64.const 6.283185307179586)))
    (if (f64.le (local.get $r) (f64.const 0.0))
      (then (local.set $r (f64.add (local.get $r) (f64.const 6.283185307179586))))
    )
    (f64.sub (local.get $r) (f64.const 3.141592653589793))
  )

  (func $smootherstep (param $t f64) (result f64)
    (local $c f64)
    (local.set $c (call $clampUnit (local.get $t)))
    (f64.mul (f64.mul (local.get $c) (f64.mul (local.get $c) (local.get $c)))
      (f64.add (f64.mul (local.get $c) (f64.sub (f64.mul (local.get $c) (f64.const 6.0)) (f64.const 15.0))) (f64.const 10.0))
    )
  )

  (func $smootherstepDeriv (param $t f64) (result f64)
    (local $c f64) (local $inv f64)
    (local.set $c (call $clampUnit (local.get $t)))
    (local.set $inv (f64.sub (f64.const 1.0) (local.get $c)))
    (f64.mul (f64.const 30.0) (f64.mul (f64.mul (local.get $c) (local.get $c)) (f64.mul (local.get $inv) (local.get $inv))))
  )

  ;; Batch station proximity scan & discovery mask evaluation. Returns bestIdx or -1.
  ;; Writes bestDist -> outScalars[0] (143360) and per-station outFlags[i] (73728).
  (func (export "scanStations")
    (param $count i32)
    (param $vTs0 f64) (param $vS f64) (param $vU f64) (param $vH f64)
    (param $C f64) (param $surfR f64) (param $rimR f64) (param $underR f64)
    (result i32)
    (local $i i32) (local $off8 i32) (local $off4 i32) (local $flag i32) (local $kind i32)
    (local $bestIdx i32) (local $bestDist f64)
    (local $ds1 f64) (local $dSurf f64) (local $ds2 f64) (local $dVault f64) (local $dBest f64)
    (local $uFlag i32)

    (local.set $bestIdx (i32.const -1))
    (local.set $bestDist (f64.const inf))
    (if (i32.or (i32.le_s (local.get $count) (i32.const 0)) (f64.le (local.get $C) (f64.const 0.0)))
      (then
        (f64.store (i32.const 143360) (f64.const inf))
        (return (i32.const -1))
      )
    )
    (if (i32.gt_s (local.get $count) (i32.const 1024)) (then (local.set $count (i32.const 1024))))

    (local.set $i (i32.const 0))
    (loop $stLoop
      (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
      (local.set $flag (i32.load (i32.add (i32.const 65536) (local.get $off4))))
      (local.set $uFlag (i32.const 0))
      (if (i32.ge_s (local.get $flag) (i32.const 0))
        (then
          (local.set $off8 (i32.shl (local.get $i) (i32.const 3)))
          (local.set $ds1
            (call $deltaPosS
              (local.get $vTs0) (local.get $vS)
              (f64.load (local.get $off8))
              (f64.load (i32.add (i32.const 8192) (local.get $off8)))
              (local.get $C)
            )
          )
          (local.set $dSurf
            (call $hypot3
              (local.get $ds1)
              (f64.sub (f64.load (i32.add (i32.const 16384) (local.get $off8))) (local.get $vU))
              (f64.sub (f64.load (i32.add (i32.const 24576) (local.get $off8))) (local.get $vH))
            )
          )
          (local.set $ds2
            (call $deltaPosS
              (local.get $vTs0) (local.get $vS)
              (f64.load (i32.add (i32.const 32768) (local.get $off8)))
              (f64.load (i32.add (i32.const 40960) (local.get $off8)))
              (local.get $C)
            )
          )
          (local.set $dVault
            (call $hypot3
              (local.get $ds2)
              (f64.sub (f64.load (i32.add (i32.const 49152) (local.get $off8))) (local.get $vU))
              (f64.sub (f64.load (i32.add (i32.const 57344) (local.get $off8))) (local.get $vH))
            )
          )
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

  ;; Evaluates compressed ride sample + physical carriage speed + effectiveG at a single hopFrac,
  ;; writing (ts0, s, u, h, yaw, pitch, dEase, physSpeed, effG, visualSpeed, ds, du) to caller slots.
  (func $evalRideAt
    (param $safeFromS f64) (param $safeFromU f64) (param $ds f64) (param $du f64)
    (param $startH f64) (param $endH f64) (param $cruiseFromH f64) (param $cruiseToH f64)
    (param $C f64) (param $halfW f64) (param $tiles f64)
    (param $isRimHop i32) (param $dirCode i32)
    (param $radiusM f64) (param $spinOmega f64) (param $pitchLimit f64) (param $hopDur f64)
    (param $hopFrac f64) (param $idx i32) (param $writeScalars i32)
    (local $f f64) (local $ease f64) (local $dEase f64)
    (local $curAbsS f64) (local $ts0 f64) (local $s f64) (local $curU f64)
    (local $curH f64) (local $dhDeriv f64) (local $k f64) (local $sk f64) (local $dsk f64)
    (local $vS f64) (local $vU f64) (local $horiz f64) (local $yaw f64) (local $pitch f64)
    (local $rEff f64) (local $spinSpeed f64) (local $ramp f64) (local $bell f64) (local $physSpeed f64)
    (local $vTotal f64) (local $denom f64) (local $v2 f64) (local $effG f64) (local $visSpeed f64)
    (local $off8 i32)

    (local.set $f (call $clampUnit (local.get $hopFrac)))
    (local.set $ease (call $smootherstep (local.get $f)))
    (local.set $dEase (call $smootherstepDeriv (local.get $f)))
    (local.set $curAbsS (call $floorMod (f64.add (local.get $safeFromS) (f64.mul (local.get $ds) (local.get $ease))) (local.get $C)))

    ;; wrapPos(outPos, C) exact tile split
    (local.set $ts0 (f64.floor (f64.div (local.get $curAbsS) (f64.const 64.0))))
    (local.set $s (f64.sub (local.get $curAbsS) (f64.mul (local.get $ts0) (f64.const 64.0))))
    (if (f64.ge (local.get $s) (f64.const 64.0))
      (then
        (local.set $s (f64.const 0.0))
        (local.set $ts0 (f64.add (local.get $ts0) (f64.const 1.0)))
      )
      (else
        (if (f64.lt (local.get $s) (f64.const 0.0)) (then (local.set $s (f64.const 0.0))))
      )
    )
    (local.set $ts0 (call $floorMod (local.get $ts0) (local.get $tiles)))
    (local.set $curU
      (call $clamp
        (f64.add (local.get $safeFromU) (f64.mul (local.get $du) (local.get $ease)))
        (f64.neg (local.get $halfW))
        (local.get $halfW)
      )
    )

    ;; Vertical profile: descent [0..0.16], cruise [0.16..0.84], ascent [0.84..1.0].
    (if (f64.lt (local.get $f) (f64.const 0.16))
      (then
        (local.set $k (f64.div (local.get $f) (f64.const 0.16)))
        (local.set $sk (call $smootherstep (local.get $k)))
        (local.set $dsk (call $smootherstepDeriv (local.get $k)))
        (local.set $curH (f64.add (local.get $startH) (f64.mul (f64.sub (local.get $cruiseFromH) (local.get $startH)) (local.get $sk))))
        (local.set $dhDeriv (f64.div (f64.mul (f64.sub (local.get $cruiseFromH) (local.get $startH)) (local.get $dsk)) (f64.const 0.16)))
      )
      (else
        (if (f64.gt (local.get $f) (f64.const 0.84))
          (then
            (local.set $k (f64.div (f64.sub (local.get $f) (f64.const 0.84)) (f64.const 0.16)))
            (local.set $sk (call $smootherstep (local.get $k)))
            (local.set $dsk (call $smootherstepDeriv (local.get $k)))
            (local.set $curH (f64.add (local.get $cruiseToH) (f64.mul (f64.sub (local.get $endH) (local.get $cruiseToH)) (local.get $sk))))
            (local.set $dhDeriv (f64.div (f64.mul (f64.sub (local.get $endH) (local.get $cruiseToH)) (local.get $dsk)) (f64.const 0.16)))
          )
          (else
            (local.set $k (f64.div (f64.sub (local.get $f) (f64.const 0.16)) (f64.const 0.68)))
            (local.set $curH (f64.add (local.get $cruiseFromH) (f64.mul (f64.sub (local.get $cruiseToH) (local.get $cruiseFromH)) (local.get $k))))
            (local.set $dhDeriv (f64.div (f64.sub (local.get $cruiseToH) (local.get $cruiseFromH)) (f64.const 0.68)))
          )
        )
      )
    )

    ;; Look angles (yaw, pitch)
    (local.set $vS (f64.mul (local.get $ds) (local.get $dEase)))
    (local.set $vU (f64.mul (local.get $du) (local.get $dEase)))
    (local.set $horiz (call $hypot3 (local.get $vS) (local.get $vU) (f64.const 0.0)))
    (if (f64.gt (local.get $horiz) (f64.const 1e-4))
      (then
        (local.set $yaw (call $wrapAngle (call $atan2 (local.get $vU) (local.get $vS))))
        (local.set $pitch
          (call $clamp
            (f64.mul (call $atan2 (local.get $dhDeriv) (local.get $horiz)) (f64.const 0.65))
            (f64.neg (local.get $pitchLimit))
            (local.get $pitchLimit)
          )
        )
      )
      (else
        (if (i32.and (f64.eq (local.get $ds) (f64.const 0.0)) (f64.eq (local.get $du) (f64.const 0.0)))
          (then (local.set $yaw (f64.const 0.0)))
          (else (local.set $yaw (call $wrapAngle (call $atan2 (local.get $du) (local.get $ds)))))
        )
        (local.set $pitch (f64.const 0.0))
      )
    )

    ;; Physical carriage speed & effectiveG
    (local.set $rEff (f64.max (f64.const 1000.0) (f64.sub (local.get $radiusM) (local.get $curH))))
    (local.set $spinSpeed (f64.mul (local.get $spinOmega) (local.get $rEff)))
    (local.set $physSpeed (f64.const 0.0))
    (if (local.get $isRimHop)
      (then
        (local.set $ramp (f64.const 1.0))
        (if (f64.lt (local.get $f) (f64.const 0.25))
          (then (local.set $ramp (call $smootherstep (f64.div (local.get $f) (f64.const 0.25)))))
          (else
            (if (f64.gt (local.get $f) (f64.const 0.75))
              (then (local.set $ramp (call $smootherstep (f64.div (f64.sub (f64.const 1.0) (local.get $f)) (f64.const 0.25)))))
            )
          )
        )
        (if (i32.lt_s (local.get $dirCode) (i32.const 0))
          (then (local.set $physSpeed (f64.mul (f64.neg (local.get $spinSpeed)) (local.get $ramp))))
          (else
            (if (i32.gt_s (local.get $dirCode) (i32.const 0))
              (then (local.set $physSpeed (f64.mul (f64.mul (local.get $spinSpeed) (f64.const 0.5)) (local.get $ramp))))
            )
          )
        )
      )
      (else
        (local.set $bell
          (call $smootherstep
            (if (result f64) (f64.lt (local.get $f) (f64.const 0.5))
              (then (f64.mul (local.get $f) (f64.const 2.0)))
              (else (f64.mul (f64.sub (f64.const 1.0) (local.get $f)) (f64.const 2.0)))
            )
          )
        )
        (if (i32.ne (local.get $dirCode) (i32.const 0))
          (then
            (local.set $physSpeed (f64.mul (f64.min (f64.const 10000.0) (f64.mul (local.get $spinSpeed) (f64.const 0.35))) (local.get $bell)))
            (if (i32.lt_s (local.get $dirCode) (i32.const 0))
              (then (local.set $physSpeed (f64.neg (local.get $physSpeed))))
            )
          )
        )
      )
    )

    (local.set $vTotal (f64.add (local.get $spinSpeed) (local.get $physSpeed)))
    (local.set $denom (f64.mul (local.get $rEff) (f64.const 9.80665)))
    (local.set $effG (f64.const 0.0))
    (if (i32.and (call $isFinite (local.get $vTotal)) (f64.gt (local.get $denom) (f64.const 0.0)))
      (then
        (local.set $v2 (f64.mul (local.get $vTotal) (local.get $vTotal)))
        (if (call $isFinite (local.get $v2))
          (then (local.set $effG (f64.div (local.get $v2) (local.get $denom))))
          (else (local.set $effG (f64.mul (f64.div (local.get $vTotal) (local.get $denom)) (local.get $vTotal))))
        )
      )
    )

    (local.set $visSpeed
      (if (result f64) (f64.gt (local.get $hopDur) (f64.const 0.0))
        (then (f64.div (local.get $horiz) (local.get $hopDur)))
        (else (f64.const 0.0))
      )
    )

    (if (local.get $writeScalars)
      (then
        (f64.store (i32.const 143368) (local.get $ts0))
        (f64.store (i32.const 143376) (local.get $s))
        (f64.store (i32.const 143384) (local.get $curU))
        (f64.store (i32.const 143392) (local.get $curH))
        (f64.store (i32.const 143400) (local.get $yaw))
        (f64.store (i32.const 143408) (local.get $pitch))
        (f64.store (i32.const 143416) (local.get $dEase))
        (f64.store (i32.const 143424) (local.get $physSpeed))
        (f64.store (i32.const 143432) (local.get $effG))
        (f64.store (i32.const 143440) (local.get $visSpeed))
        (f64.store (i32.const 143448) (local.get $ds))
        (f64.store (i32.const 143456) (local.get $du))
      )
      (else
        (local.set $off8 (i32.shl (local.get $idx) (i32.const 3)))
        (f64.store (i32.add (i32.const 77824) (local.get $off8)) (local.get $ts0))
        (f64.store (i32.add (i32.const 86016) (local.get $off8)) (local.get $s))
        (f64.store (i32.add (i32.const 94208) (local.get $off8)) (local.get $curU))
        (f64.store (i32.add (i32.const 102400) (local.get $off8)) (local.get $curH))
        (f64.store (i32.add (i32.const 110592) (local.get $off8)) (local.get $yaw))
        (f64.store (i32.add (i32.const 118784) (local.get $off8)) (local.get $pitch))
        (f64.store (i32.add (i32.const 126976) (local.get $off8)) (local.get $physSpeed))
        (f64.store (i32.add (i32.const 135168) (local.get $off8)) (local.get $effG))
      )
    )
  )

  ;; Single-point or batch compressed ride kinematics evaluator (`count <= 0` writes outScalars[1..12];
  ;; `count > 0` loops over inFracs[0..count-1] writing SoA output arrays).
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
    (local $dirCode i32) (local $i i32)

    (local.set $safeFromU (call $clamp (local.get $fromU) (f64.neg (local.get $halfW)) (local.get $halfW)))
    (local.set $safeToU (call $clamp (local.get $toU) (f64.neg (local.get $halfW)) (local.get $halfW)))
    (local.set $du (f64.sub (local.get $safeToU) (local.get $safeFromU)))
    (local.set $ds (call $deltaPosS (local.get $fromTs0) (local.get $fromS) (local.get $toTs0) (local.get $toS) (local.get $C)))
    (local.set $safeFromS (call $floorMod (f64.add (f64.mul (local.get $fromTs0) (f64.const 64.0)) (local.get $fromS)) (local.get $C)))
    (local.set $tiles (f64.div (local.get $C) (f64.const 64.0)))
    (local.set $startH (f64.add (local.get $fromSurfH) (local.get $eyeHeightM)))
    (local.set $endH (f64.add (local.get $toSurfH) (local.get $eyeHeightM)))
    (local.set $clr (select (f64.const 3.2) (f64.const 2.5) (local.get $isRimHop)))
    (local.set $cruiseFromH (f64.add (local.get $fromVaultH) (local.get $clr)))
    (local.set $cruiseToH (f64.add (local.get $toVaultH) (local.get $clr)))
    (local.set $dirCode
      (if (result i32) (f64.lt (f64.abs (local.get $ds)) (f64.mul (f64.abs (local.get $du)) (f64.const 0.25)))
        (then (i32.const 0))
        (else (select (i32.const 1) (i32.const -1) (f64.ge (local.get $ds) (f64.const 0.0))))
      )
    )

    (if (i32.le_s (local.get $count) (i32.const 0))
      (then
        (call $evalRideAt
          (local.get $safeFromS) (local.get $safeFromU) (local.get $ds) (local.get $du)
          (local.get $startH) (local.get $endH) (local.get $cruiseFromH) (local.get $cruiseToH)
          (local.get $C) (local.get $halfW) (local.get $tiles)
          (local.get $isRimHop) (local.get $dirCode)
          (local.get $radiusM) (local.get $spinOmega) (local.get $pitchLimit) (local.get $hopDur)
          (local.get $singleFrac) (i32.const 0) (i32.const 1)
        )
        (return)
      )
    )

    (if (i32.gt_s (local.get $count) (i32.const 1024)) (then (local.set $count (i32.const 1024))))
    (local.set $i (i32.const 0))
    (loop $batchLoop
      (call $evalRideAt
        (local.get $safeFromS) (local.get $safeFromU) (local.get $ds) (local.get $du)
        (local.get $startH) (local.get $endH) (local.get $cruiseFromH) (local.get $cruiseToH)
        (local.get $C) (local.get $halfW) (local.get $tiles)
        (local.get $isRimHop) (local.get $dirCode)
        (local.get $radiusM) (local.get $spinOmega) (local.get $pitchLimit) (local.get $hopDur)
        (f64.load (i32.shl (local.get $i) (i32.const 3))) (local.get $i) (i32.const 0)
      )
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $batchLoop (i32.lt_s (local.get $i) (local.get $count)))
    )
  )
)
