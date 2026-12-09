;; Hand-written WebAssembly kernel for @arcward/sim spatial presence angular projection,
;; exact minimax f64 chord geometry, and overhead-arch / regional filtering (#1544).
;; Strictly <= 4,096 bytes with zero external imports for synchronous `new WebAssembly.Module`.
(module
  (memory (export "mem") 2 256)

  ;; High-accuracy f64 sin(x) for x in [0, pi/2] via 19th-degree Taylor/Horner polynomial (< 1 ULP).
  (func $sinHalfPi (param $x f64) (result f64)
    (local $x2 f64)
    (local $p f64)
    (local.set $x2 (f64.mul (local.get $x) (local.get $x)))
    (local.set $p (f64.const -8.22063524662433e-18))
    (local.set $p (f64.add (f64.const 2.8114572543455206e-15) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const -7.647163731819816e-13) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const 1.6059043836821613e-10) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const -2.505210838544172e-8) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const 2.7557319223985893e-6) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.0001984126984126984) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const 0.008333333333333333) (f64.mul (local.get $x2) (local.get $p))))
    (local.set $p (f64.add (f64.const -0.16666666666666666) (f64.mul (local.get $x2) (local.get $p))))
    (f64.add (local.get $x) (f64.mul (f64.mul (local.get $x) (local.get $x2)) (local.get $p)))
  )

  ;; Overflow-safe fastHypot(a, b) matching cluster.ts bit-for-bit.
  (func $fastHypot (param $a f64) (param $b f64) (result f64)
    (local $ax f64)
    (local $ay f64)
    (local $mx f64)
    (local $ra f64)
    (local $rb f64)
    (local.set $ax (f64.abs (local.get $a)))
    (local.set $ay (f64.abs (local.get $b)))
    (local.set $mx (f64.max (local.get $ax) (local.get $ay)))
    (if (f64.eq (local.get $mx) (f64.const 0.0))
      (then (return (f64.const 0.0)))
    )
    (if (i32.and (f64.gt (local.get $mx) (f64.const 1e-150)) (f64.lt (local.get $mx) (f64.const 1e150)))
      (then (return (f64.sqrt (f64.add (f64.mul (local.get $a) (local.get $a)) (f64.mul (local.get $b) (local.get $b))))))
    )
    (local.set $ra (f64.div (local.get $ax) (local.get $mx)))
    (local.set $rb (f64.div (local.get $ay) (local.get $mx)))
    (f64.mul (local.get $mx) (f64.sqrt (f64.add (f64.mul (local.get $ra) (local.get $ra)) (f64.mul (local.get $rb) (local.get $rb)))))
  )

  ;; Batch evaluation of wrapped phiRad in (-pi, pi] and 3D chord distances for N normalized
  ;; (sNorm, uNorm) pairs around (viewerSNorm, viewerUM, twoR, halfW).
  (func (export "batchOffsetsAndChords")
    (param $n i32)
    (param $twoR f64)
    (param $halfW f64)
    (param $viewerSNorm f64)
    (param $viewerUM f64)
    (param $sNormPtr i32)
    (param $uNormPtr i32)
    (param $outPhiPtr i32)
    (param $outChordPtr i32)

    (local $i i32)
    (local $dSN f64)
    (local $sn f64)
    (local $phi f64)
    (local $du f64)
    (local $arc f64)
    (local $twoPi f64)
    (local $pi f64)

    (if (i32.le_s (local.get $n) (i32.const 0)) (then (return)))
    (local.set $twoPi (f64.const 6.283185307179586))
    (local.set $pi (f64.const 3.141592653589793))
    (local.set $i (i32.const 0))

    (loop $loop
      (local.set $sn (f64.load (local.get $sNormPtr)))
      (if (i32.or (f64.lt (local.get $sn) (f64.const 0.0)) (f64.ge (local.get $sn) (f64.const 1.0)))
        (then
          (local.set $sn (f64.sub (local.get $sn) (f64.floor (local.get $sn))))
          (if (f64.ge (local.get $sn) (f64.const 1.0)) (then (local.set $sn (f64.const 0.0))))
        )
      )
      (local.set $dSN (f64.sub (local.get $sn) (local.get $viewerSNorm)))
      (if (f64.le (local.get $dSN) (f64.const -0.5))
        (then (local.set $dSN (f64.add (local.get $dSN) (f64.const 1.0))))
        (else
          (if (f64.gt (local.get $dSN) (f64.const 0.5))
            (then (local.set $dSN (f64.sub (local.get $dSN) (f64.const 1.0))))
          )
        )
      )
      (local.set $phi (f64.mul (local.get $dSN) (local.get $twoPi)))
      (if (f64.le (local.get $phi) (f64.neg (local.get $pi)))
        (then (local.set $phi (f64.add (local.get $phi) (local.get $twoPi))))
      )

      (local.set $du
        (f64.sub
          (f64.mul
            (f64.min (f64.const 1.0) (f64.max (f64.const -1.0) (f64.load (local.get $uNormPtr))))
            (local.get $halfW))
          (local.get $viewerUM)))
      (local.set $arc (f64.mul (local.get $twoR) (call $sinHalfPi (f64.mul (f64.abs (local.get $phi)) (f64.const 0.5)))))

      (f64.store (local.get $outPhiPtr) (if (result f64) (f64.eq (local.get $phi) (f64.const 0.0)) (then (f64.const 0.0)) (else (local.get $phi))))
      (f64.store (local.get $outChordPtr) (call $fastHypot (local.get $arc) (local.get $du)))

      (local.set $sNormPtr (i32.add (local.get $sNormPtr) (i32.const 8)))
      (local.set $uNormPtr (i32.add (local.get $uNormPtr) (i32.const 8)))
      (local.set $outPhiPtr (i32.add (local.get $outPhiPtr) (i32.const 8)))
      (local.set $outChordPtr (i32.add (local.get $outChordPtr) (i32.const 8)))
      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $loop (i32.lt_s (local.get $i) (local.get $n)))
    )
  )

  ;; Projects N groups, flags FLAG_OVERHEAD_ARCH (1) where |phi| >= archMinPhiRad, filters by
  ;; onlyArch / onlyRegional, partitions into archArr[] vs combArr[], and writes [archCount, nearCount].
  (func (export "projectAndPartitionGroups")
    (param $groupCount i32)
    (param $twoR f64)
    (param $halfW f64)
    (param $viewerSNorm f64)
    (param $viewerUM f64)
    (param $archMinPhiRad f64)
    (param $regionalMaxM f64)
    (param $onlyArch i32)
    (param $onlyRegional i32)
    (param $sNormPtr i32)
    (param $uNormPtr i32)
    (param $flagsPtr i32)
    (param $phiPtr i32)
    (param $chordPtr i32)
    (param $archArrPtr i32)
    (param $combArrPtr i32)
    (param $outCountsPtr i32)

    (local $idx i32)
    (local $f i32)
    (local $dSN f64)
    (local $phi f64)
    (local $absPhi f64)
    (local $du f64)
    (local $arc f64)
    (local $chord f64)
    (local $archCount i32)
    (local $nearCount i32)
    (local $isArch i32)
    (local $twoPi f64)
    (local $pi f64)

    (local.set $archCount (i32.const 0))
    (local.set $nearCount (i32.const 0))
    (local.set $twoPi (f64.const 6.283185307179586))
    (local.set $pi (f64.const 3.141592653589793))

    (if (i32.gt_s (local.get $groupCount) (i32.const 0))
      (then
        (local.set $idx (i32.const 0))
        (loop $grpLoop
          (local.set $f (i32.load8_u (i32.add (local.get $flagsPtr) (local.get $idx))))
          (if (i32.and (local.get $f) (i32.const 4))
            (then
              (local.set $phi (f64.load (i32.add (local.get $phiPtr) (i32.shl (local.get $idx) (i32.const 3)))))
              (local.set $du (f64.load (i32.add (local.get $chordPtr) (i32.shl (local.get $idx) (i32.const 3)))))
            )
            (else
              (local.set $dSN (f64.sub (f64.load (i32.add (local.get $sNormPtr) (i32.shl (local.get $idx) (i32.const 3)))) (local.get $viewerSNorm)))
              (if (f64.le (local.get $dSN) (f64.const -0.5))
                (then (local.set $dSN (f64.add (local.get $dSN) (f64.const 1.0))))
                (else
                  (if (f64.gt (local.get $dSN) (f64.const 0.5))
                    (then (local.set $dSN (f64.sub (local.get $dSN) (f64.const 1.0))))
                  )
                )
              )
              (local.set $phi (f64.mul (local.get $dSN) (local.get $twoPi)))
              (if (f64.le (local.get $phi) (f64.neg (local.get $pi)))
                (then (local.set $phi (f64.add (local.get $phi) (local.get $twoPi))))
              )
              (local.set $du
                (f64.sub
                  (f64.mul (f64.load (i32.add (local.get $uNormPtr) (i32.shl (local.get $idx) (i32.const 3)))) (local.get $halfW))
                  (local.get $viewerUM)))
            )
          )

          (local.set $absPhi (f64.abs (local.get $phi)))
          (local.set $arc (f64.mul (local.get $twoR) (call $sinHalfPi (f64.mul (local.get $absPhi) (f64.const 0.5)))))
          (local.set $chord (call $fastHypot (local.get $arc) (local.get $du)))

          (if (f64.eq (local.get $chord) (local.get $chord))
            (then
              (f64.store (i32.add (local.get $phiPtr) (i32.shl (local.get $idx) (i32.const 3))) (local.get $phi))
              (f64.store (i32.add (local.get $chordPtr) (i32.shl (local.get $idx) (i32.const 3))) (local.get $chord))
              (local.set $isArch (f64.ge (local.get $absPhi) (local.get $archMinPhiRad)))
              (if (local.get $isArch)
                (then
                  (i32.store8 (i32.add (local.get $flagsPtr) (local.get $idx)) (i32.or (i32.and (local.get $f) (i32.const 3)) (i32.const 1)))
                )
                (else
                  (i32.store8 (i32.add (local.get $flagsPtr) (local.get $idx)) (i32.and (local.get $f) (i32.const 3)))
                )
              )

              (if (i32.and
                    (i32.or (i32.eqz (local.get $onlyArch)) (local.get $isArch))
                    (i32.or (i32.eqz (local.get $onlyRegional)) (f64.le (local.get $chord) (local.get $regionalMaxM))))
                (then
                  (if (local.get $isArch)
                    (then
                      (i32.store (i32.add (local.get $archArrPtr) (i32.shl (local.get $archCount) (i32.const 2))) (local.get $idx))
                      (local.set $archCount (i32.add (local.get $archCount) (i32.const 1)))
                    )
                    (else
                      (i32.store (i32.add (local.get $combArrPtr) (i32.shl (local.get $nearCount) (i32.const 2))) (local.get $idx))
                      (local.set $nearCount (i32.add (local.get $nearCount) (i32.const 1)))
                    )
                  )
                )
              )
            )
          )

          (local.set $idx (i32.add (local.get $idx) (i32.const 1)))
          (br_if $grpLoop (i32.lt_s (local.get $idx) (local.get $groupCount)))
        )
      )
    )

    (i32.store (local.get $outCountsPtr) (local.get $archCount))
    (i32.store (i32.add (local.get $outCountsPtr) (i32.const 4)) (local.get $nearCount))
  )
)
