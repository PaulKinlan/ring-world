;; Synchronous zero-import WAT/WASM kernel for per-frame fauna culling,
;; body-plan bucketing (0..4), and 64-byte GPU instance packing (<= 4,096 B).
(module
  (memory (export "memory") 4)

  ;; IEEE-754 finite check: abs(x) < +inf returns 1 for finite floats, 0 for NaN/+-Inf.
  (func $is_finite_f64 (param $x f64) (result i32)
    (f64.lt (f64.abs (local.get $x)) (f64.const inf))
  )

  (func $is_finite_f32 (param $x f32) (result i32)
    (f32.lt (f32.abs (local.get $x)) (f32.const inf))
  )

  ;; JavaScript truncated remainder parity: a % b = a - trunc(a / b) * b
  (func $fmod_f64 (param $a f64) (param $b f64) (result f64)
    (f64.sub
      (local.get $a)
      (f64.mul (f64.trunc (f64.div (local.get $a) (local.get $b))) (local.get $b))
    )
  )

  ;; Executes Pass 1 (cull + record survivors into candPtr + count buckets[0..4]),
  ;; prefix sums bucketOffsets[0..4], and Pass 2 (scatter 64-byte GPU instances).
  ;; Returns total packed visible fauna count (`<= cap`).
  (func (export "pack_fauna") (param $cfg i32) (result i32)
    (local $circ f64)
    (local $halfCirc f64)
    (local $tiles f64)
    (local $halfTiles f64)
    (local $camTs0 f64)
    (local $camS f64)
    (local $camU f64)
    (local $camH f64)
    (local $maxDistSq f64)
    (local $fwdS f64)
    (local $fwdU f64)

    (local $limit i32)
    (local $cap i32)
    (local $speciesCount i32)
    (local $ts0Len i32)
    (local $pitchLen i32)
    (local $speedLen i32)
    (local $velLen i32)
    (local $phaseLen i32)

    (local $speciesPtr i32)
    (local $ts0Ptr i32)
    (local $sPtr i32)
    (local $uPtr i32)
    (local $hPtr i32)
    (local $yawPtr i32)
    (local $pitchPtr i32)
    (local $speedPtr i32)
    (local $velSPtr i32)
    (local $velUPtr i32)
    (local $phasePtr i32)
    (local $spIdPtr i32)
    (local $candPtr i32)
    (local $outPtr i32)
    (local $lensPtr i32)
    (local $offsPtr i32)
    (local $cursPtr i32)

    (local $i i32)
    (local $accepted i32)
    (local $spIdx i32)
    (local $spBase i32)
    (local $planId i32)
    (local $ts0 f64)
    (local $rawS f64)
    (local $rawU f64)
    (local $rawH32 f32)
    (local $rawH f64)
    (local $dt f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $distSq f64)
    (local $behindPad f64)
    (local $cBase i32)

    (local $p i32)
    (local $cursor i32)
    (local $bLen i32)

    (local $slot i32)
    (local $oBase i32)
    (local $yaw f32)
    (local $pitch f32)
    (local $speed f64)
    (local $vs f64)
    (local $vu f64)
    (local $cruise f64)
    (local $speedNorm f32)
    (local $phase32 f32)
    (local $phaseMod f64)
    (local $candDs f32)
    (local $candDu f32)

    ;; Load f64 header params
    (local.set $circ (f64.load offset=0 (local.get $cfg)))
    (local.set $halfCirc (f64.load offset=8 (local.get $cfg)))
    (local.set $tiles (f64.load offset=16 (local.get $cfg)))
    (local.set $halfTiles (f64.load offset=24 (local.get $cfg)))
    (local.set $camTs0 (f64.load offset=32 (local.get $cfg)))
    (local.set $camS (f64.load offset=40 (local.get $cfg)))
    (local.set $camU (f64.load offset=48 (local.get $cfg)))
    (local.set $camH (f64.load offset=56 (local.get $cfg)))
    (local.set $maxDistSq (f64.load offset=64 (local.get $cfg)))
    (local.set $fwdS (f64.load offset=72 (local.get $cfg)))
    (local.set $fwdU (f64.load offset=80 (local.get $cfg)))

    ;; Load lengths & pointers
    (local.set $limit (i32.load offset=88 (local.get $cfg)))
    (local.set $cap (i32.load offset=92 (local.get $cfg)))
    (local.set $speciesCount (i32.load offset=96 (local.get $cfg)))
    (local.set $ts0Len (i32.load offset=100 (local.get $cfg)))
    (local.set $pitchLen (i32.load offset=104 (local.get $cfg)))
    (local.set $speedLen (i32.load offset=108 (local.get $cfg)))
    (local.set $velLen (i32.load offset=112 (local.get $cfg)))
    (local.set $phaseLen (i32.load offset=116 (local.get $cfg)))

    (local.set $speciesPtr (i32.load offset=120 (local.get $cfg)))
    (local.set $ts0Ptr (i32.load offset=124 (local.get $cfg)))
    (local.set $sPtr (i32.load offset=128 (local.get $cfg)))
    (local.set $uPtr (i32.load offset=132 (local.get $cfg)))
    (local.set $hPtr (i32.load offset=136 (local.get $cfg)))
    (local.set $yawPtr (i32.load offset=140 (local.get $cfg)))
    (local.set $pitchPtr (i32.load offset=144 (local.get $cfg)))
    (local.set $speedPtr (i32.load offset=148 (local.get $cfg)))
    (local.set $velSPtr (i32.load offset=152 (local.get $cfg)))
    (local.set $velUPtr (i32.load offset=156 (local.get $cfg)))
    (local.set $phasePtr (i32.load offset=160 (local.get $cfg)))
    (local.set $spIdPtr (i32.load offset=164 (local.get $cfg)))
    (local.set $candPtr (i32.load offset=168 (local.get $cfg)))
    (local.set $outPtr (i32.load offset=172 (local.get $cfg)))
    (local.set $lensPtr (i32.load offset=176 (local.get $cfg)))
    (local.set $offsPtr (i32.load offset=180 (local.get $cfg)))
    (local.set $cursPtr (i32.load offset=184 (local.get $cfg)))

    ;; Zero bucketLens[0..4] and bucketOffsets[0..4] (20 bytes each)
    (memory.fill (local.get $lensPtr) (i32.const 0) (i32.const 20))
    (memory.fill (local.get $offsPtr) (i32.const 0) (i32.const 20))

    ;; Pass 1: Cull creatures around camera, wrap seam, count per bodyPlan.
    (local.set $i (i32.const 0))
    (local.set $accepted (i32.const 0))
    (block $done_p1
      (loop $loop_p1
        (br_if $done_p1 (i32.ge_s (local.get $i) (local.get $limit)))
        (br_if $done_p1 (i32.ge_s (local.get $accepted) (local.get $cap)))

        (block $skip_p1
          ;; Species lookup & validity
          (local.set $spIdx
            (i32.load16_u
              (i32.add (local.get $spIdPtr) (i32.shl (local.get $i) (i32.const 1)))
            )
          )
          (br_if $skip_p1 (i32.ge_u (local.get $spIdx) (local.get $speciesCount)))
          (local.set $spBase
            (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48)))
          )
          ;; Check valid flag at +44
          (br_if $skip_p1 (f32.eq (f32.load offset=44 (local.get $spBase)) (f32.const 0.0)))

          ;; Load ts0 (or 0.0) & finite guard
          (if (i32.lt_s (local.get $i) (local.get $ts0Len))
            (then
              (local.set $ts0
                (f64.load (i32.add (local.get $ts0Ptr) (i32.shl (local.get $i) (i32.const 3))))
              )
              (br_if $skip_p1 (i32.eqz (call $is_finite_f64 (local.get $ts0))))
            )
            (else
              (local.set $ts0 (f64.const 0.0))
            )
          )

          (local.set $rawS
            (f64.load (i32.add (local.get $sPtr) (i32.shl (local.get $i) (i32.const 3))))
          )
          (br_if $skip_p1 (i32.eqz (call $is_finite_f64 (local.get $rawS))))

          (local.set $rawU
            (f64.load (i32.add (local.get $uPtr) (i32.shl (local.get $i) (i32.const 3))))
          )
          (br_if $skip_p1 (i32.eqz (call $is_finite_f64 (local.get $rawU))))

          (local.set $rawH32
            (f32.load (i32.add (local.get $hPtr) (i32.shl (local.get $i) (i32.const 2))))
          )
          (br_if $skip_p1 (i32.eqz (call $is_finite_f32 (local.get $rawH32))))
          (local.set $rawH (f64.promote_f32 (local.get $rawH32)))

          ;; Seam-safe tile wrap
          (local.set $dt (f64.sub (local.get $ts0) (local.get $camTs0)))
          (if
            (i32.or
              (f64.gt (local.get $dt) (local.get $halfTiles))
              (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
            )
            (then
              (local.set $dt (call $fmod_f64 (local.get $dt) (local.get $tiles)))
              (if (f64.gt (local.get $dt) (local.get $halfTiles))
                (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
                (else
                  (if (f64.lt (local.get $dt) (f64.neg (local.get $halfTiles)))
                    (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
                  )
                )
              )
            )
          )

          ;; ds = dt * 64.0 + (rawS - camS)
          (local.set $ds
            (f64.add
              (f64.mul (local.get $dt) (f64.const 64.0))
              (f64.sub (local.get $rawS) (local.get $camS))
            )
          )
          (if
            (i32.or
              (f64.gt (local.get $ds) (local.get $halfCirc))
              (f64.le (local.get $ds) (f64.neg (local.get $halfCirc)))
            )
            (then
              (local.set $ds (call $fmod_f64 (local.get $ds) (local.get $circ)))
              (if (f64.gt (local.get $ds) (local.get $halfCirc))
                (then (local.set $ds (f64.sub (local.get $ds) (local.get $circ))))
                (else
                  (if (f64.le (local.get $ds) (f64.neg (local.get $halfCirc)))
                    (then (local.set $ds (f64.add (local.get $ds) (local.get $circ))))
                  )
                )
              )
            )
          )

          (local.set $du (f64.sub (local.get $rawU) (local.get $camU)))
          (local.set $dh (f64.sub (local.get $rawH) (local.get $camH)))
          (local.set $distSq
            (f64.add
              (f64.add
                (f64.mul (local.get $ds) (local.get $ds))
                (f64.mul (local.get $du) (local.get $du))
              )
              (f64.mul (local.get $dh) (local.get $dh))
            )
          )
          ;; Skip if distSq > maxDistSq or NaN
          (br_if $skip_p1 (i32.eqz (f64.le (local.get $distSq) (local.get $maxDistSq))))

          ;; Behind-camera cull
          (local.set $behindPad (f64.promote_f32 (f32.load offset=8 (local.get $spBase))))
          (br_if $skip_p1
            (f64.lt
              (f64.add
                (f64.mul (local.get $ds) (local.get $fwdS))
                (f64.mul (local.get $du) (local.get $fwdU))
              )
              (f64.neg (local.get $behindPad))
            )
          )

          ;; Extract planId (0..4) & check bucket overflow against cap (always safe since accepted < cap)
          (local.set $planId
            (i32.trunc_f32_s (f32.load offset=0 (local.get $spBase)))
          )
          (if (i32.lt_s (local.get $planId) (i32.const 0))
            (then (local.set $planId (i32.const 0)))
          )
          (if (i32.gt_s (local.get $planId) (i32.const 4))
            (then (local.set $planId (i32.const 4)))
          )

          ;; Record candidate `{ i, planId, ds32, du32 }` (16 B)
          (local.set $cBase
            (i32.add (local.get $candPtr) (i32.shl (local.get $accepted) (i32.const 4)))
          )
          (i32.store offset=0 (local.get $cBase) (local.get $i))
          (i32.store offset=4 (local.get $cBase) (local.get $planId))
          (f32.store offset=8 (local.get $cBase) (f32.demote_f64 (local.get $ds)))
          (f32.store offset=12 (local.get $cBase) (f32.demote_f64 (local.get $du)))

          ;; lens[planId]++
          (i32.store
            (i32.add (local.get $lensPtr) (i32.shl (local.get $planId) (i32.const 2)))
            (i32.add
              (i32.load
                (i32.add (local.get $lensPtr) (i32.shl (local.get $planId) (i32.const 2)))
              )
              (i32.const 1)
            )
          )
          (local.set $accepted (i32.add (local.get $accepted) (i32.const 1)))
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop_p1)
      )
    )

    (if (i32.eqz (local.get $accepted))
      (then (return (i32.const 0)))
    )

    ;; Prefix sums across planId = 0..4 into bucketOffsets & bucketCursors
    (local.set $p (i32.const 0))
    (local.set $cursor (i32.const 0))
    (block $done_pref
      (loop $loop_pref
        (br_if $done_pref (i32.ge_s (local.get $p) (i32.const 5)))
        (i32.store
          (i32.add (local.get $offsPtr) (i32.shl (local.get $p) (i32.const 2)))
          (local.get $cursor)
        )
        (i32.store
          (i32.add (local.get $cursPtr) (i32.shl (local.get $p) (i32.const 2)))
          (local.get $cursor)
        )
        (local.set $bLen
          (i32.load (i32.add (local.get $lensPtr) (i32.shl (local.get $p) (i32.const 2))))
        )
        (local.set $cursor (i32.add (local.get $cursor) (local.get $bLen)))
        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $loop_pref)
      )
    )

    ;; Pass 2: Stream survivors into bucket-ordered 64-byte GPU instances.
    (local.set $p (i32.const 0))
    (block $done_p2
      (loop $loop_p2
        (br_if $done_p2 (i32.ge_s (local.get $p) (local.get $accepted)))

        (local.set $cBase
          (i32.add (local.get $candPtr) (i32.shl (local.get $p) (i32.const 4)))
        )
        (local.set $i (i32.load offset=0 (local.get $cBase)))
        (local.set $planId (i32.load offset=4 (local.get $cBase)))
        (local.set $candDs (f32.load offset=8 (local.get $cBase)))
        (local.set $candDu (f32.load offset=12 (local.get $cBase)))

        ;; slot = cursors[planId]++
        (local.set $slot
          (i32.load (i32.add (local.get $cursPtr) (i32.shl (local.get $planId) (i32.const 2))))
        )
        (i32.store
          (i32.add (local.get $cursPtr) (i32.shl (local.get $planId) (i32.const 2)))
          (i32.add (local.get $slot) (i32.const 1))
        )
        (local.set $oBase
          (i32.add (local.get $outPtr) (i32.shl (local.get $slot) (i32.const 6)))
        )

        ;; Species record base
        (local.set $spIdx
          (i32.load16_u
            (i32.add (local.get $spIdPtr) (i32.shl (local.get $i) (i32.const 1)))
          )
        )
        (local.set $spBase
          (i32.add (local.get $speciesPtr) (i32.mul (local.get $spIdx) (i32.const 48)))
        )

        ;; posScale: (ds, du, absH, scaleM)
        (f32.store offset=0 (local.get $oBase) (local.get $candDs))
        (f32.store offset=4 (local.get $oBase) (local.get $candDu))
        (f32.store offset=8 (local.get $oBase)
          (f32.load (i32.add (local.get $hPtr) (i32.shl (local.get $i) (i32.const 2))))
        )
        (f32.store offset=12 (local.get $oBase) (f32.load offset=4 (local.get $spBase)))

        ;; yawRad
        (local.set $yaw
          (f32.load (i32.add (local.get $yawPtr) (i32.shl (local.get $i) (i32.const 2))))
        )
        (if (i32.eqz (call $is_finite_f32 (local.get $yaw)))
          (then (local.set $yaw (f32.const 0.0)))
        )

        ;; pitchRad
        (if (i32.lt_s (local.get $i) (local.get $pitchLen))
          (then
            (local.set $pitch
              (f32.load (i32.add (local.get $pitchPtr) (i32.shl (local.get $i) (i32.const 2))))
            )
            (if (i32.eqz (call $is_finite_f32 (local.get $pitch)))
              (then (local.set $pitch (f32.const 0.0)))
            )
          )
          (else
            (local.set $pitch (f32.const 0.0))
          )
        )

        ;; speedMps or hypot(velS, velU)
        (local.set $speed (f64.const 0.0))
        (if (i32.lt_s (local.get $i) (local.get $speedLen))
          (then
            (local.set $rawH32
              (f32.load (i32.add (local.get $speedPtr) (i32.shl (local.get $i) (i32.const 2))))
            )
            (if (call $is_finite_f32 (local.get $rawH32))
              (then
                (local.set $speed (f64.max (f64.const 0.0) (f64.promote_f32 (local.get $rawH32))))
              )
            )
          )
          (else
            (if (i32.lt_s (local.get $i) (local.get $velLen))
              (then
                (local.set $rawH32
                  (f32.load (i32.add (local.get $velSPtr) (i32.shl (local.get $i) (i32.const 2))))
                )
                (local.set $phase32
                  (f32.load (i32.add (local.get $velUPtr) (i32.shl (local.get $i) (i32.const 2))))
                )
                (if
                  (i32.and
                    (call $is_finite_f32 (local.get $rawH32))
                    (call $is_finite_f32 (local.get $phase32))
                  )
                  (then
                    (local.set $vs (f64.promote_f32 (local.get $rawH32)))
                    (local.set $vu (f64.promote_f32 (local.get $phase32)))
                    (local.set $speed
                      (f64.sqrt
                        (f64.add
                          (f64.mul (local.get $vs) (local.get $vs))
                          (f64.mul (local.get $vu) (local.get $vu))
                        )
                      )
                    )
                  )
                )
              )
            )
          )
        )

        (local.set $cruise (f64.promote_f32 (f32.load offset=16 (local.get $spBase))))
        (local.set $speedNorm
          (f32.demote_f64 (f64.min (f64.const 2.5) (f64.div (local.get $speed) (local.get $cruise))))
        )

        ;; phaseOffset
        (local.set $phase32 (f32.const 0.0))
        (if (i32.lt_s (local.get $i) (local.get $phaseLen))
          (then
            (local.set $phase32
              (f32.load (i32.add (local.get $phasePtr) (i32.shl (local.get $i) (i32.const 2))))
            )
            (if (i32.eqz (call $is_finite_f32 (local.get $phase32)))
              (then
                (local.set $phaseMod
                  (call $fmod_f64
                    (f64.mul (f64.convert_i32_s (local.get $i)) (f64.const 0.73))
                    (f64.const 6.283185307179586)
                  )
                )
                (local.set $phase32 (f32.demote_f64 (local.get $phaseMod)))
              )
            )
          )
          (else
            (local.set $phaseMod
              (call $fmod_f64
                (f64.mul (f64.convert_i32_s (local.get $i)) (f64.const 0.73))
                (f64.const 6.283185307179586)
              )
            )
            (local.set $phase32 (f32.demote_f64 (local.get $phaseMod)))
          )
        )

        ;; orientMotion: (yawRad, pitchRad, speedNorm, phaseOffset)
        (f32.store offset=16 (local.get $oBase) (local.get $yaw))
        (f32.store offset=20 (local.get $oBase) (local.get $pitch))
        (f32.store offset=24 (local.get $oBase) (local.get $speedNorm))
        (f32.store offset=28 (local.get $oBase) (local.get $phase32))

        ;; baseAlbedoRough: (r, g, b, heightAspect)
        (f32.store offset=32 (local.get $oBase) (f32.load offset=20 (local.get $spBase)))
        (f32.store offset=36 (local.get $oBase) (f32.load offset=24 (local.get $spBase)))
        (f32.store offset=40 (local.get $oBase) (f32.load offset=28 (local.get $spBase)))
        (f32.store offset=44 (local.get $oBase) (f32.load offset=12 (local.get $spBase)))

        ;; accentPlan: (accentR, accentG, accentB, planId)
        (f32.store offset=48 (local.get $oBase) (f32.load offset=32 (local.get $spBase)))
        (f32.store offset=52 (local.get $oBase) (f32.load offset=36 (local.get $spBase)))
        (f32.store offset=56 (local.get $oBase) (f32.load offset=40 (local.get $spBase)))
        (f32.store offset=60 (local.get $oBase) (f32.convert_i32_s (local.get $planId)))

        (local.set $p (i32.add (local.get $p) (i32.const 1)))
        (br $loop_p2)
      )
    )

    (local.get $accepted)
  )
)
