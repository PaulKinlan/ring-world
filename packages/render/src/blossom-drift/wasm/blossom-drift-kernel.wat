;; Synchronous zero-import static-memory WAT/WASM placement kernel for BlossomDriftPass (#736, #2873).
;; Single static 64 KiB page (0 memory.grow). Layout:
;;   0..63      : header (seed: i64@0, C: f64@8, margin: f64@16, pairs: i32@24)
;;   256..4351  : anchorAbsS     f64[512]
;;   4352..6399 : anchorU        f32[512]
;;   6400..8447 : anchorGroundH  f32[512]
;;   8448..10495: anchorBaseAgl  f32[512]
;;  10496..12543: anchorFallSpd  f32[512]
;;  12544..14591: anchorDriftSpd f32[512]
;;  14592..16639: anchorTumbleHz f32[512]
;;  16640..18687: anchorPhaseRad f32[512]
;;  18688..20735: anchorHueSeed  f32[512]
;;  20736..22783: anchorSizeM    f32[512]
;;  22784..24831: anchorAspect   f32[512]
;;  24832..25343: anchorKind     u8[512]
;;  25344..49919: out instances  f32[512 * 12]
(module
  (memory (export "mem") 1)

  ;; SplitMix64 hash matching placement.ts `mix64` over unsigned 64-bit integers.
  (func $mix64 (param $x i64) (result i64)
    (local $z i64)
    (local.set $z (i64.add (local.get $x) (i64.const 0x9e3779b97f4a7c15)))
    (local.set $z
      (i64.mul
        (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 30)))
        (i64.const 0xbf58476d1ce4e5b9)
      )
    )
    (local.set $z
      (i64.mul
        (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 27)))
        (i64.const 0x94d049bb133111eb)
      )
    )
    (i64.xor (local.get $z) (i64.shr_u (local.get $z) (i64.const 31)))
  )

  ;; Upper 53 bits scaled by 2^-53, matching `Number((h >> 11n) & 0x1fffffffffffffn) / 9007199254740992`.
  (func $u01 (param $h i64) (result f64)
    (f64.mul
      (f64.convert_i64_u
        (i64.and (i64.shr_u (local.get $h) (i64.const 11)) (i64.const 0x1fffffffffffff))
      )
      (f64.const 0x1p-53)
    )
  )

  ;; Exact floorMod(x, 1) for finite x in (-1, 16) matching @arcward/core `floorMod`.
  (func $floor_mod_unit (param $x f64) (result f64)
    (local $r f64)
    (if (f64.lt (local.get $x) (f64.const 0))
      (then
        (local.set $r (f64.add (local.get $x) (f64.const 1)))
        (if (f64.ge (local.get $r) (f64.const 1))
          (then (return (f64.const 0)))
        )
        (return (local.get $r))
      )
    )
    (local.set $r (f64.sub (local.get $x) (f64.floor (local.get $x))))
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (local.get $r)
  )

  ;; Exact floorMod(x, C) for C > 0 and x in (-C, 2*C), with clean trunc fallback outside.
  (func $floor_mod_c (param $x f64) (param $c f64) (result f64)
    (local $r f64)
    (if (f64.lt (local.get $x) (f64.const 0))
      (then
        (if (f64.gt (local.get $x) (f64.neg (local.get $c)))
          (then
            (local.set $r (f64.add (local.get $x) (local.get $c)))
            (if (f64.ge (local.get $r) (local.get $c))
              (then (return (f64.const 0)))
            )
            (return (local.get $r))
          )
        )
      )
      (else
        (if (f64.lt (local.get $x) (local.get $c))
          (then
            (if (f64.eq (local.get $x) (f64.const 0))
              (then (return (f64.const 0)))
            )
            (return (local.get $x))
          )
        )
        (local.set $r (f64.sub (local.get $x) (local.get $c)))
        (if (f64.lt (local.get $r) (local.get $c))
          (then
            (if (f64.eq (local.get $r) (f64.const 0))
              (then (return (f64.const 0)))
            )
            (return (local.get $r))
          )
        )
      )
    )
    (local.set $r
      (f64.sub
        (local.get $x)
        (f64.mul (f64.trunc (f64.div (local.get $x) (local.get $c))) (local.get $c))
      )
    )
    (if (f64.eq (local.get $r) (f64.const 0))
      (then (return (f64.const 0)))
    )
    (if (f64.lt (local.get $r) (f64.const 0))
      (then
        (local.set $r (f64.add (local.get $r) (local.get $c)))
        (if (f64.ge (local.get $r) (local.get $c))
          (then (return (f64.const 0)))
        )
      )
    )
    (local.get $r)
  )

  ;; Exact O'Neill Option B window-strip + margin exclusion matching `isBlossomInOneillWindow`.
  (func $is_window (param $absSM f64) (param $c f64) (param $pairsF f64) (param $margin f64) (result i32)
    (local $sNorm f64)
    (local.set $sNorm (f64.div (call $floor_mod_c (local.get $absSM) (local.get $c)) (local.get $c)))
    (if (f64.ge (call $floor_mod_unit (f64.mul (call $floor_mod_unit (local.get $sNorm)) (local.get $pairsF))) (f64.const 0.5))
      (then (return (i32.const 1)))
    )
    (if (f64.ge (call $floor_mod_unit (f64.mul (call $floor_mod_unit (f64.sub (local.get $sNorm) (local.get $margin))) (local.get $pairsF))) (f64.const 0.5))
      (then (return (i32.const 1)))
    )
    (if (f64.ge (call $floor_mod_unit (f64.mul (call $floor_mod_unit (f64.add (local.get $sNorm) (local.get $margin))) (local.get $pairsF))) (f64.const 0.5))
      (then (return (i32.const 1)))
    )
    (i32.const 0)
  )

  ;; Configures seed and ring geometry constants once per cache rebuild.
  (func (export "beginRebuild")
    (param $seedLo i32)
    (param $seedHi i32)
    (param $c f64)
    (param $pairs i32)
    (param $margin f64)
    (i64.store (i32.const 0)
      (i64.or
        (i64.extend_i32_u (local.get $seedLo))
        (i64.shl (i64.extend_i32_u (local.get $seedHi)) (i64.const 32))
      )
    )
    (f64.store (i32.const 8) (local.get $c))
    (f64.store (i32.const 16) (local.get $margin))
    (i32.store (i32.const 24) (local.get $pairs))
  )

  ;; Fast Option B window-strip predicate using configured header parameters.
  (func (export "isWindowStrip") (param $absSM f64) (result i32)
    (local $pairs i32)
    (local.set $pairs (i32.load (i32.const 24)))
    (if (i32.le_s (local.get $pairs) (i32.const 0))
      (then (return (i32.const 0)))
    )
    (call $is_window
      (local.get $absSM)
      (f64.load (i32.const 8))
      (f64.convert_i32_s (local.get $pairs))
      (f64.load (i32.const 16))
    )
  )

  ;; Generates 2 or 3 anchors for a surviving woodland grid cell and appends into SoA buffers.
  ;; Returns updated anchor count (<= cap).
  (func (export "emitCell")
    (param $count i32)
    (param $cap i32)
    (param $cs f64)
    (param $cu f64)
    (param $cellCenterS f64)
    (param $cellCenterU f64)
    (param $cellStepS f64)
    (param $groundH f64)
    (result i32)
    (local $c f64)
    (local $margin f64)
    (local $pairs i32)
    (local $pairsF f64)
    (local $seed i64)
    (local $cellKey i64)
    (local $hCell i64)
    (local $perCell i32)
    (local $k i32)
    (local $hk i64)
    (local $h2 i64)
    (local $h3 i64)
    (local $offS f64)
    (local $offU f64)
    (local $anchorS f64)
    (local $kind i32)
    (local $sizeRand f64)
    (local $off4 i32)

    (local.set $seed (i64.load (i32.const 0)))
    (local.set $c (f64.load (i32.const 8)))
    (local.set $margin (f64.load (i32.const 16)))
    (local.set $pairs (i32.load (i32.const 24)))
    (local.set $pairsF (f64.convert_i32_s (local.get $pairs)))

    (local.set $cellKey
      (i64.xor
        (i64.xor
          (local.get $seed)
          (i64.mul (i64.trunc_f64_s (local.get $cs)) (i64.const 0x517cc1b727220a95))
        )
        (i64.mul
          (i64.add (i64.trunc_f64_s (local.get $cu)) (i64.const 0x40000000))
          (i64.const 0x2545f4914f6cdd1d)
        )
      )
    )
    (local.set $hCell (call $mix64 (local.get $cellKey)))
    (local.set $perCell
      (select (i32.const 2) (i32.const 3) (f64.lt (call $u01 (local.get $hCell)) (f64.const 0.5)))
    )

    (local.set $k (i32.const 0))
    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $k) (local.get $perCell)))
        (br_if $done (i32.ge_s (local.get $count) (local.get $cap)))

        (local.set $hk
          (call $mix64
            (i64.xor
              (local.get $hCell)
              (i64.mul (i64.extend_i32_s (i32.add (local.get $k) (i32.const 1))) (i64.const 0x94d049bb133111eb))
            )
          )
        )
        (local.set $h2 (call $mix64 (i64.xor (local.get $hk) (i64.const 0xbf58476d1ce4e5b9))))
        (local.set $h3 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x9e3779b97f4a7c15))))

        (local.set $offS
          (f64.mul
            (f64.mul (f64.sub (call $u01 (local.get $hk)) (f64.const 0.5)) (local.get $cellStepS))
            (f64.const 0.9)
          )
        )
        (local.set $offU
          (f64.mul
            (f64.mul (f64.sub (call $u01 (local.get $h2)) (f64.const 0.5)) (f64.const 18.0))
            (f64.const 0.9)
          )
        )
        (local.set $anchorS
          (call $floor_mod_c (f64.add (local.get $cellCenterS) (local.get $offS)) (local.get $c))
        )

        (if (i32.gt_s (local.get $pairs) (i32.const 0))
          (then
            (if (i32.ne (call $is_window (local.get $anchorS) (local.get $c) (local.get $pairsF) (local.get $margin)) (i32.const 0))
              (then
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $loop)
              )
            )
          )
        )

        (local.set $kind
          (select (i32.const 0) (i32.const 1) (f64.lt (call $u01 (local.get $h3)) (f64.const 0.55)))
        )
        (local.set $sizeRand (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x55)))))

        (local.set $off4 (i32.shl (local.get $count) (i32.const 2)))
        ;; anchorAbsS[count] at base 256 (stride 8)
        (f64.store (i32.add (i32.const 256) (i32.shl (local.get $count) (i32.const 3))) (local.get $anchorS))
        ;; anchorU[count] at base 4352
        (f32.store (i32.add (i32.const 4352) (local.get $off4))
          (f32.demote_f64 (f64.add (local.get $cellCenterU) (local.get $offU)))
        )
        ;; anchorGroundH[count] at base 6400
        (f32.store (i32.add (i32.const 6400) (local.get $off4)) (f32.demote_f64 (local.get $groundH)))
        ;; anchorBaseAgl[count] at base 8448
        (f32.store (i32.add (i32.const 8448) (local.get $off4))
          (f32.demote_f64
            (f64.add
              (f64.const 1.0)
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x11)))) (f64.const 25.0))
            )
          )
        )
        ;; anchorFallSpeed[count] at base 10496
        (f32.store (i32.add (i32.const 10496) (local.get $off4))
          (f32.demote_f64
            (f64.add
              (f64.const 0.45)
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h2) (i64.const 0x22)))) (f64.const 0.9))
            )
          )
        )
        ;; anchorDriftSpeed[count] at base 12544
        (f32.store (i32.add (i32.const 12544) (local.get $off4))
          (f32.demote_f64
            (f64.add
              (f64.const 1.8)
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0x33)))) (f64.const 2.8))
            )
          )
        )
        ;; anchorTumbleHz[count] at base 14592
        (f32.store (i32.add (i32.const 14592) (local.get $off4))
          (f32.demote_f64
            (f64.add
              (f64.const 1.2)
              (f64.mul (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x44)))) (f64.const 1.9))
            )
          )
        )
        ;; anchorPhaseRad[count] at base 16640
        (f32.store (i32.add (i32.const 16640) (local.get $off4))
          (f32.demote_f64
            (f64.mul
              (f64.mul
                (call $u01 (call $mix64 (i64.xor (local.get $h3) (i64.const 0x66))))
                (f64.const 3.141592653589793)
              )
              (f64.const 2.0)
            )
          )
        )
        ;; anchorHueSeed[count] at base 18688
        (f32.store (i32.add (i32.const 18688) (local.get $off4))
          (f32.demote_f64 (call $u01 (call $mix64 (i64.xor (local.get $hk) (i64.const 0x77)))))
        )
        ;; anchorSizeM[count] at base 20736
        (f32.store (i32.add (i32.const 20736) (local.get $off4))
          (f32.demote_f64
            (if (result f64) (i32.eq (local.get $kind) (i32.const 0))
              (then (f64.add (f64.const 0.19) (f64.mul (local.get $sizeRand) (f64.const 0.11))))
              (else (f64.add (f64.const 0.22) (f64.mul (local.get $sizeRand) (f64.const 0.12))))
            )
          )
        )
        ;; anchorAspect[count] at base 22784
        (f32.store (i32.add (i32.const 22784) (local.get $off4))
          (f32.demote_f64
            (select (f64.const 0.78) (f64.const 0.58) (i32.eq (local.get $kind) (i32.const 0)))
          )
        )
        ;; anchorKind[count] at base 24832
        (i32.store8 (i32.add (i32.const 24832) (local.get $count)) (local.get $kind))

        (local.set $count (i32.add (local.get $count) (i32.const 1)))
        (local.set $k (i32.add (local.get $k) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $count)
  )

  ;; Packs visible petal/leaf anchors within `maxR2` into `instances` (`12 * f32` per instance).
  (func (export "packVisible")
    (param $anchorCount i32)
    (param $wrappedCamS f64)
    (param $camU f64)
    (param $c f64)
    (param $maxR2 f64)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $off4 i32)
    (local $outBase i32)
    (local $halfC f64)
    (local $aS f64)
    (local $aU f64)
    (local $relS f64)
    (local $relU f64)

    (local.set $halfC (f64.mul (f64.const 0.5) (local.get $c)))
    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))

    (block $done
      (loop $loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $anchorCount)))

        (local.set $off4 (i32.shl (local.get $i) (i32.const 2)))
        (local.set $aS (f64.load (i32.add (i32.const 256) (i32.shl (local.get $i) (i32.const 3)))))
        (local.set $aU (f64.promote_f32 (f32.load (i32.add (i32.const 4352) (local.get $off4)))))

        (local.set $relS
          (call $floor_mod_c (f64.sub (local.get $aS) (local.get $wrappedCamS)) (local.get $c))
        )
        (if (f64.gt (local.get $relS) (local.get $halfC))
          (then (local.set $relS (f64.sub (local.get $relS) (local.get $c))))
        )
        (local.set $relU (f64.sub (local.get $aU) (local.get $camU)))

        (if
          (f64.le
            (f64.add
              (f64.mul (local.get $relS) (local.get $relS))
              (f64.mul (local.get $relU) (local.get $relU))
            )
            (local.get $maxR2)
          )
          (then
            (local.set $outBase (i32.add (i32.const 25344) (i32.mul (local.get $visible) (i32.const 48))))
            (f32.store (local.get $outBase) (f32.demote_f64 (local.get $relS)))
            (f32.store (i32.add (local.get $outBase) (i32.const 4)) (f32.demote_f64 (local.get $relU)))
            (f32.store (i32.add (local.get $outBase) (i32.const 8))
              (f32.load (i32.add (i32.const 6400) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 12))
              (f32.load (i32.add (i32.const 8448) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 16))
              (f32.load (i32.add (i32.const 10496) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 20))
              (f32.load (i32.add (i32.const 12544) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 24))
              (f32.load (i32.add (i32.const 14592) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 28))
              (f32.load (i32.add (i32.const 16640) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 32))
              (f32.convert_i32_u (i32.load8_u (i32.add (i32.const 24832) (local.get $i))))
            )
            (f32.store (i32.add (i32.const 36) (local.get $outBase))
              (f32.load (i32.add (i32.const 18688) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 40))
              (f32.load (i32.add (i32.const 20736) (local.get $off4)))
            )
            (f32.store (i32.add (local.get $outBase) (i32.const 44))
              (f32.load (i32.add (i32.const 22784) (local.get $off4)))
            )
            (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $loop)
      )
    )
    (local.get $visible)
  )
)
