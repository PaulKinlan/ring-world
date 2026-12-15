;; Synchronously compilable (<= 4,096 B), zero-import WAT/WASM kernel for `@arcward/render`
;; `?flags=building` (#1366):
;;   1. `pack_building_batch`: Float64 ring-seam wrapping `deltaPosS`, distance culling,
;;      prefix-sum `kindId` (0..4) bucketing, and 64 B GPU instance buffer packing.
;;   2. `mesh_reset` / `mesh_set_base` / `mesh_push_prism`: outward CW procedural part geometry.
(module
  ;; 16 pages = 1,048,576 B static layout (no memory.grow):
  ;;   0..59        : f32[15] DEFAULT_PART_TINTS (5 * 3)
  ;;   64..83       : i32[5]  partCounts
  ;;   96..115      : i32[5]  partOffsets
  ;;   128..147     : i32[5]  partCursors
  ;;   160..171     : i32     vertFloatsCount, idxCount, baseVert
  ;;   176..195     : i32[5]  ghostCounts
  ;;   208..227     : i32[5]  ghostOffsets
  ;;   240..259     : i32[5]  ghostCursors
  ;;   1024..       : IN_TS0..IN_SHELTERED (CAP_IN = 8192)
  ;;   607232..     : B_IDX, B_DS, B_DU (CAP_OUT = 4096)
  ;;   656384..     : OUT_INST f32[4096 * 16]
  ;;   918528..     : MESH_VERTS f32[8192]
  ;;   951296..     : MESH_INDICES u16[2048]
  ;;   960512..     : IN_PREVIEW u8[8192]
  (memory (export "mem") 16 16)

  (data (i32.const 0)
    "\8f\c2\75\3e\0a\d7\23\3e\ec\51\b8\3d" ;; 0: timber-beam [0.24, 0.16, 0.09]
    "\7b\14\ae\3e\0a\d7\a3\3e\e1\7a\94\3e" ;; 1: stone-wall  [0.34, 0.32, 0.29]
    "\ec\51\38\3e\3d\0a\57\3e\00\00\80\3e" ;; 2: roof-slate  [0.18, 0.21, 0.25]
    "\ec\51\b8\3e\5c\8f\c2\3e\3d\0a\d7\3e" ;; 3: alloy-strut [0.36, 0.38, 0.42]
    "\b8\1e\85\3e\8f\c2\75\3e\ae\47\61\3e" ;; 4: beacon      [0.26, 0.24, 0.22]
  )

  (func $is_finite_f64 (param $x f64) (result i32)
    (f64.eq (f64.sub (local.get $x) (local.get $x)) (f64.const 0.0))
  )

  (func $clamp_f64 (param $x f64) (param $lo f64) (param $hi f64) (result f64)
    (if (i32.eqz (call $is_finite_f64 (local.get $x)))
      (then (return (local.get $lo)))
    )
    (f64.max (local.get $lo) (f64.min (local.get $hi) (local.get $x)))
  )

  (func $delta_pos_s
    (param $camTs0 f64) (param $camS f64)
    (param $bTs0 f64) (param $bS f64)
    (param $circM f64)
    (result f64)
    (local $tiles f64)
    (local $halfT f64)
    (local $dt f64)
    (local $d f64)
    (local $halfC f64)

    (local.set $tiles (f64.div (local.get $circM) (f64.const 64.0)))
    (local.set $halfT (f64.mul (local.get $tiles) (f64.const 0.5)))
    (local.set $dt (f64.sub (local.get $bTs0) (local.get $camTs0)))
    (local.set $dt
      (f64.sub
        (local.get $dt)
        (f64.mul (f64.trunc (f64.div (local.get $dt) (local.get $tiles))) (local.get $tiles))
      )
    )
    (if (f64.gt (local.get $dt) (local.get $halfT))
      (then (local.set $dt (f64.sub (local.get $dt) (local.get $tiles))))
      (else
        (if (f64.lt (local.get $dt) (f64.neg (local.get $halfT)))
          (then (local.set $dt (f64.add (local.get $dt) (local.get $tiles))))
        )
      )
    )

    (local.set $d
      (f64.add
        (f64.mul (local.get $dt) (f64.const 64.0))
        (f64.sub (local.get $bS) (local.get $camS))
      )
    )
    (local.set $d
      (f64.sub
        (local.get $d)
        (f64.mul (f64.trunc (f64.div (local.get $d) (local.get $circM))) (local.get $circM))
      )
    )
    (local.set $halfC (f64.mul (local.get $circM) (f64.const 0.5)))
    (if (f64.gt (local.get $d) (local.get $halfC))
      (then (local.set $d (f64.sub (local.get $d) (local.get $circM))))
      (else
        (if (f64.le (local.get $d) (f64.neg (local.get $halfC)))
          (then (local.set $d (f64.add (local.get $d) (local.get $circM))))
        )
      )
    )
    (local.get $d)
  )

  (func (export "pack_building_batch")
    (param $limit i32)
    (param $maxCap i32)
    (param $camTs0 f64)
    (param $camS f64)
    (param $camU f64)
    (param $camH f64)
    (param $circM f64)
    (param $maxDistSq f64)
    (param $flags i32)
    (param $provR f64)
    (param $provG f64)
    (param $provB f64)
    (result i32)
    (local $i i32)
    (local $visible i32)
    (local $kId i32)
    (local $p i32)
    (local $running i32)
    (local $slot i32)
    (local $src i32)
    (local $base i32)
    (local $tintBase i32)
    (local $bTs0 f64)
    (local $ds f64)
    (local $du f64)
    (local $dh f64)
    (local $dSq f64)
    (local $uScale f64)
    (local $sx f64)
    (local $sy f64)
    (local $sz f64)
    (local $yaw f64)
    (local $pitch f64)
    (local $weather f64)
    (local $seedNorm f64)
    (local $jitter f64)
    (local $r f64)
    (local $g f64)
    (local $b f64)
    (local $hasProv i32)
    (local $pMode i32)
    (local $isGhost i32)
    (local $cursorAddr i32)

    ;; Zero counts[0..4] & ghostCounts[0..4]
    (i32.store (i32.const 64) (i32.const 0))
    (i32.store (i32.const 68) (i32.const 0))
    (i32.store (i32.const 72) (i32.const 0))
    (i32.store (i32.const 76) (i32.const 0))
    (i32.store (i32.const 80) (i32.const 0))
    (i32.store (i32.const 176) (i32.const 0))
    (i32.store (i32.const 180) (i32.const 0))
    (i32.store (i32.const 184) (i32.const 0))
    (i32.store (i32.const 188) (i32.const 0))
    (i32.store (i32.const 192) (i32.const 0))

    (if (i32.or (i32.le_s (local.get $limit) (i32.const 0)) (i32.le_s (local.get $maxCap) (i32.const 0)))
      (then (return (i32.const 0)))
    )

    ;; Pass 1: cull, ring-seam wrap, count buckets
    (local.set $i (i32.const 0))
    (local.set $visible (i32.const 0))
    (block $pass1_done
      (loop $pass1
        (br_if $pass1_done
          (i32.or
            (i32.ge_s (local.get $i) (local.get $limit))
            (i32.ge_s (local.get $visible) (local.get $maxCap))
          )
        )
        (local.set $bTs0
          (if (result f64) (i32.and (local.get $flags) (i32.const 1))
            (then (f64.load (i32.add (i32.const 1024) (i32.shl (local.get $i) (i32.const 3)))))
            (else (f64.const 0.0))
          )
        )
        (local.set $ds
          (call $delta_pos_s
            (local.get $camTs0)
            (local.get $camS)
            (local.get $bTs0)
            (f64.load (i32.add (i32.const 66560) (i32.shl (local.get $i) (i32.const 3))))
            (local.get $circM)
          )
        )
        (local.set $du
          (f64.sub
            (f64.load (i32.add (i32.const 132096) (i32.shl (local.get $i) (i32.const 3))))
            (local.get $camU)
          )
        )
        (local.set $dh
          (f64.sub
            (f64.promote_f32 (f32.load (i32.add (i32.const 197632) (i32.shl (local.get $i) (i32.const 2)))))
            (local.get $camH)
          )
        )
        (if
          (i32.and
            (i32.and (call $is_finite_f64 (local.get $ds)) (call $is_finite_f64 (local.get $du)))
            (call $is_finite_f64 (local.get $dh))
          )
          (then
            (local.set $dSq
              (f64.add
                (f64.mul (local.get $ds) (local.get $ds))
                (f64.add (f64.mul (local.get $du) (local.get $du)) (f64.mul (local.get $dh) (local.get $dh)))
              )
            )
            (if (f64.le (local.get $dSq) (local.get $maxDistSq))
              (then
                (local.set $kId (i32.load8_u (i32.add (i32.const 590848) (local.get $i))))
                (if (i32.gt_u (local.get $kId) (i32.const 4))
                  (then (local.set $kId (i32.const 4)))
                )
                (local.set $pMode
                  (if (result i32) (i32.and (local.get $flags) (i32.const 8192))
                    (then (i32.load8_u (i32.add (i32.const 960512) (local.get $i))))
                    (else (i32.const 0))
                  )
                )
                (if (i32.gt_u (local.get $pMode) (i32.const 3))
                  (then (local.set $pMode (i32.const 0)))
                )
                (local.set $cursorAddr
                  (if (result i32)
                    (i32.or (i32.eq (local.get $pMode) (i32.const 1)) (i32.eq (local.get $pMode) (i32.const 2)))
                    (then (i32.add (i32.const 176) (i32.shl (local.get $kId) (i32.const 2))))
                    (else (i32.add (i32.const 64) (i32.shl (local.get $kId) (i32.const 2))))
                  )
                )
                (i32.store
                  (local.get $cursorAddr)
                  (i32.add (i32.load (local.get $cursorAddr)) (i32.const 1))
                )
                (i32.store (i32.add (i32.const 607232) (i32.shl (local.get $visible) (i32.const 2))) (local.get $i))
                (f32.store (i32.add (i32.const 623616) (i32.shl (local.get $visible) (i32.const 2))) (f32.demote_f64 (local.get $ds)))
                (f32.store (i32.add (i32.const 640000) (i32.shl (local.get $visible) (i32.const 2))) (f32.demote_f64 (local.get $du)))
                (local.set $visible (i32.add (local.get $visible) (i32.const 1)))
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $pass1)
      )
    )

    (if (i32.eqz (local.get $visible)) (then (return (i32.const 0))))

    ;; Prefix sums: solid offsets/cursors then ghost offsets/cursors
    (local.set $running (i32.const 0))
    (local.set $p (i32.const 0))
    (loop $pfx
      (i32.store (i32.add (i32.const 96) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (i32.store (i32.add (i32.const 128) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (local.set $running
        (i32.add (local.get $running) (i32.load (i32.add (i32.const 64) (i32.shl (local.get $p) (i32.const 2)))))
      )
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $pfx (i32.lt_s (local.get $p) (i32.const 5)))
    )
    (local.set $p (i32.const 0))
    (loop $gpfx
      (i32.store (i32.add (i32.const 208) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (i32.store (i32.add (i32.const 240) (i32.shl (local.get $p) (i32.const 2))) (local.get $running))
      (local.set $running
        (i32.add (local.get $running) (i32.load (i32.add (i32.const 176) (i32.shl (local.get $p) (i32.const 2)))))
      )
      (local.set $p (i32.add (local.get $p) (i32.const 1)))
      (br_if $gpfx (i32.lt_s (local.get $p) (i32.const 5)))
    )

    (local.set $hasProv (i32.and (local.get $flags) (i32.const 4096)))

    ;; Pass 2: scatter sorted 64 B GPU instances (solid first, ghosts appended after)
    (local.set $i (i32.const 0))
    (loop $pass2
      (local.set $src (i32.load (i32.add (i32.const 607232) (i32.shl (local.get $i) (i32.const 2)))))
      (local.set $kId (i32.load8_u (i32.add (i32.const 590848) (local.get $src))))
      (if (i32.gt_u (local.get $kId) (i32.const 4)) (then (local.set $kId (i32.const 4))))
      (local.set $pMode
        (if (result i32) (i32.and (local.get $flags) (i32.const 8192))
          (then (i32.load8_u (i32.add (i32.const 960512) (local.get $src))))
          (else (i32.const 0))
        )
      )
      (if (i32.gt_u (local.get $pMode) (i32.const 3))
        (then (local.set $pMode (i32.const 0)))
      )
      (local.set $isGhost
        (i32.or (i32.eq (local.get $pMode) (i32.const 1)) (i32.eq (local.get $pMode) (i32.const 2)))
      )
      (local.set $cursorAddr
        (i32.add
          (select (i32.const 240) (i32.const 128) (local.get $isGhost))
          (i32.shl (local.get $kId) (i32.const 2))
        )
      )
      (local.set $slot (i32.load (local.get $cursorAddr)))
      (i32.store
        (local.get $cursorAddr)
        (i32.add (local.get $slot) (i32.const 1))
      )
      ;; base byte offset = 656384 + slot * 64
      (local.set $base (i32.add (i32.const 656384) (i32.shl (local.get $slot) (i32.const 6))))

      ;; posBase: ds, du, absH, yawRad
      (f32.store offset=0 (local.get $base)
        (f32.load (i32.add (i32.const 623616) (i32.shl (local.get $i) (i32.const 2))))
      )
      (f32.store offset=4 (local.get $base)
        (f32.load (i32.add (i32.const 640000) (i32.shl (local.get $i) (i32.const 2))))
      )
      (f32.store offset=8 (local.get $base)
        (f32.load (i32.add (i32.const 197632) (i32.shl (local.get $src) (i32.const 2))))
      )
      (local.set $yaw
        (f64.promote_f32 (f32.load (i32.add (i32.const 230400) (i32.shl (local.get $src) (i32.const 2)))))
      )
      (f32.store offset=12 (local.get $base)
        (f32.demote_f64
          (if (result f64) (call $is_finite_f64 (local.get $yaw))
            (then (local.get $yaw))
            (else (f64.const 0.0))
          )
        )
      )

      ;; scaleMeta: scaleX, scaleY, scaleZ, pitchRad
      (local.set $uScale
        (if (result f64) (i32.and (local.get $flags) (i32.const 2))
          (then
            (call $clamp_f64
              (f64.promote_f32 (f32.load (i32.add (i32.const 394240) (i32.shl (local.get $src) (i32.const 2)))))
              (f64.const 0.25) (f64.const 4.0)
            )
          )
          (else (f64.const 1.0))
        )
      )
      (local.set $sx
        (if (result f64) (i32.and (local.get $flags) (i32.const 4))
          (then
            (call $clamp_f64
              (f64.promote_f32 (f32.load (i32.add (i32.const 295936) (i32.shl (local.get $src) (i32.const 2)))))
              (f64.const 0.2) (f64.const 6.0)
            )
          )
          (else (local.get $uScale))
        )
      )
      (local.set $sy
        (if (result f64) (i32.and (local.get $flags) (i32.const 8))
          (then
            (call $clamp_f64
              (f64.promote_f32 (f32.load (i32.add (i32.const 328704) (i32.shl (local.get $src) (i32.const 2)))))
              (f64.const 0.2) (f64.const 6.0)
            )
          )
          (else (local.get $uScale))
        )
      )
      (local.set $sz
        (if (result f64) (i32.and (local.get $flags) (i32.const 16))
          (then
            (call $clamp_f64
              (f64.promote_f32 (f32.load (i32.add (i32.const 361472) (i32.shl (local.get $src) (i32.const 2)))))
              (f64.const 0.2) (f64.const 6.0)
            )
          )
          (else (local.get $uScale))
        )
      )
      (local.set $pitch
        (if (result f64) (i32.and (local.get $flags) (i32.const 32))
          (then
            (local.set $pitch
              (f64.promote_f32 (f32.load (i32.add (i32.const 263168) (i32.shl (local.get $src) (i32.const 2)))))
            )
            (if (result f64) (call $is_finite_f64 (local.get $pitch))
              (then (local.get $pitch))
              (else (f64.const 0.0))
            )
          )
          (else (f64.const 0.0))
        )
      )
      (f32.store offset=16 (local.get $base) (f32.demote_f64 (local.get $sx)))
      (f32.store offset=20 (local.get $base) (f32.demote_f64 (local.get $sy)))
      (f32.store offset=24 (local.get $base) (f32.demote_f64 (local.get $sz)))
      (f32.store offset=28 (local.get $base) (f32.demote_f64 (local.get $pitch)))

      ;; seed & jitter
      (local.set $seedNorm
        (if (result f64) (i32.and (local.get $flags) (i32.const 256))
          (then
            (f64.sub
              (f64.mul
                (f64.div
                  (f64.convert_i32_u
                    (i32.and (i32.load (i32.add (i32.const 558080) (i32.shl (local.get $src) (i32.const 2)))) (i32.const 255))
                  )
                  (f64.const 255.0)
                )
                (f64.const 2.0)
              )
              (f64.const 1.0)
            )
          )
          (else (f64.const 0.0))
        )
      )
      (local.set $jitter (f64.add (f64.const 1.0) (f64.mul (local.get $seedNorm) (f64.const 0.08))))

      ;; tintRgb clamped [0.02, 0.65]
      (local.set $tintBase (i32.mul (local.get $kId) (i32.const 12)))
      (local.set $r
        (if (result f64) (i32.and (local.get $flags) (i32.const 512))
          (then (f64.promote_f32 (f32.load (i32.add (i32.const 427008) (i32.shl (local.get $src) (i32.const 2))))))
          (else
            (if (result f64) (local.get $hasProv)
              (then (local.get $provR))
              (else (f64.promote_f32 (f32.load offset=0 (local.get $tintBase))))
            )
          )
        )
      )
      (local.set $g
        (if (result f64) (i32.and (local.get $flags) (i32.const 1024))
          (then (f64.promote_f32 (f32.load (i32.add (i32.const 459776) (i32.shl (local.get $src) (i32.const 2))))))
          (else
            (if (result f64) (local.get $hasProv)
              (then (local.get $provG))
              (else (f64.promote_f32 (f32.load offset=4 (local.get $tintBase))))
            )
          )
        )
      )
      (local.set $b
        (if (result f64) (i32.and (local.get $flags) (i32.const 2048))
          (then (f64.promote_f32 (f32.load (i32.add (i32.const 492544) (i32.shl (local.get $src) (i32.const 2))))))
          (else
            (if (result f64) (local.get $hasProv)
              (then (local.get $provB))
              (else (f64.promote_f32 (f32.load offset=8 (local.get $tintBase))))
            )
          )
        )
      )
      (f32.store offset=32 (local.get $base)
        (f32.demote_f64 (call $clamp_f64 (f64.mul (local.get $r) (local.get $jitter)) (f64.const 0.02) (f64.const 0.65)))
      )
      (f32.store offset=36 (local.get $base)
        (f32.demote_f64 (call $clamp_f64 (f64.mul (local.get $g) (local.get $jitter)) (f64.const 0.02) (f64.const 0.65)))
      )
      (f32.store offset=40 (local.get $base)
        (f32.demote_f64 (call $clamp_f64 (f64.mul (local.get $b) (local.get $jitter)) (f64.const 0.02) (f64.const 0.65)))
      )
      (f32.store offset=44 (local.get $base)
        (if (result f32)
          (i32.and
            (i32.ne (i32.and (local.get $flags) (i32.const 64)) (i32.const 0))
            (i32.ne (i32.load8_u (i32.add (i32.const 599040) (local.get $src))) (i32.const 0))
          )
          (then (f32.const 1.0))
          (else (f32.const 0.0))
        )
      )

      ;; stateMeta: kindId, weathering, seedNorm, 1.0
      (f32.store offset=48 (local.get $base) (f32.convert_i32_s (local.get $kId)))
      (local.set $weather
        (if (result f64) (i32.and (local.get $flags) (i32.const 128))
          (then
            (call $clamp_f64
              (f64.promote_f32 (f32.load (i32.add (i32.const 525312) (i32.shl (local.get $src) (i32.const 2)))))
              (f64.const 0.0) (f64.const 1.0)
            )
          )
          (else (f64.const 0.2))
        )
      )
      (f32.store offset=52 (local.get $base) (f32.demote_f64 (local.get $weather)))
      (f32.store offset=56 (local.get $base) (f32.demote_f64 (local.get $seedNorm)))
      (f32.store offset=60 (local.get $base) (f32.convert_i32_s (local.get $pMode)))

      (local.set $i (i32.add (local.get $i) (i32.const 1)))
      (br_if $pass2 (i32.lt_s (local.get $i) (local.get $visible)))
    )

    (local.get $visible)
  )

  ;; -------- Procedural building mesh builder (CW outward frontFace) --------
  (func (export "mesh_reset")
    (i32.store (i32.const 160) (i32.const 0))
    (i32.store (i32.const 164) (i32.const 0))
    (i32.store (i32.const 168) (i32.const 0))
  )

  (func (export "mesh_set_base")
    (i32.store (i32.const 168) (i32.div_s (i32.load (i32.const 160)) (i32.const 8)))
  )

  (func $push_vert
    (param $x f32) (param $y f32) (param $z f32) (param $accent f32)
    (param $nx f32) (param $ny f32) (param $nz f32) (param $rough f32)
    (result i32)
    (local $vf i32)
    (local $addr i32)
    (local $len f32)
    (local $inv f32)

    (local.set $len
      (f32.sqrt
        (f32.add
          (f32.mul (local.get $nx) (local.get $nx))
          (f32.add (f32.mul (local.get $ny) (local.get $ny)) (f32.mul (local.get $nz) (local.get $nz)))
        )
      )
    )
    (if (f32.eq (local.get $len) (f32.const 0.0)) (then (local.set $len (f32.const 1.0))))
    (local.set $inv (f32.div (f32.const 1.0) (local.get $len)))

    (local.set $vf (i32.load (i32.const 160)))
    (local.set $addr (i32.add (i32.const 918528) (i32.shl (local.get $vf) (i32.const 2))))
    (f32.store offset=0 (local.get $addr) (local.get $x))
    (f32.store offset=4 (local.get $addr) (local.get $y))
    (f32.store offset=8 (local.get $addr) (local.get $z))
    (f32.store offset=12 (local.get $addr) (local.get $accent))
    (f32.store offset=16 (local.get $addr) (f32.mul (local.get $nx) (local.get $inv)))
    (f32.store offset=20 (local.get $addr) (f32.mul (local.get $ny) (local.get $inv)))
    (f32.store offset=24 (local.get $addr) (f32.mul (local.get $nz) (local.get $inv)))
    (f32.store offset=28 (local.get $addr) (local.get $rough))
    (i32.store (i32.const 160) (i32.add (local.get $vf) (i32.const 8)))
    (i32.sub (i32.div_s (local.get $vf) (i32.const 8)) (i32.load (i32.const 168)))
  )

  (func $push_quad
    (param $x0 f32) (param $y0 f32) (param $z0 f32)
    (param $x1 f32) (param $y1 f32) (param $z1 f32)
    (param $x2 f32) (param $y2 f32) (param $z2 f32)
    (param $x3 f32) (param $y3 f32) (param $z3 f32)
    (param $nx f32) (param $ny f32) (param $nz f32)
    (param $accent f32) (param $rough f32)
    (local $ax f32) (local $ay f32) (local $az f32)
    (local $bx f32) (local $by f32) (local $bz f32)
    (local $dot f32)
    (local $v0 i32) (local $v1 i32) (local $v2 i32) (local $v3 i32)
    (local $ic i32)
    (local $addr i32)

    (local.set $ax (f32.sub (local.get $x1) (local.get $x0)))
    (local.set $ay (f32.sub (local.get $y1) (local.get $y0)))
    (local.set $az (f32.sub (local.get $z1) (local.get $z0)))
    (local.set $bx (f32.sub (local.get $x2) (local.get $x0)))
    (local.set $by (f32.sub (local.get $y2) (local.get $y0)))
    (local.set $bz (f32.sub (local.get $z2) (local.get $z0)))

    ;; The mirrored view projects outward A × B clockwise.
    (local.set $dot
      (f32.add
        (f32.mul (f32.sub (f32.mul (local.get $ay) (local.get $bz)) (f32.mul (local.get $az) (local.get $by))) (local.get $nx))
        (f32.add
          (f32.mul (f32.sub (f32.mul (local.get $az) (local.get $bx)) (f32.mul (local.get $ax) (local.get $bz))) (local.get $ny))
          (f32.mul (f32.sub (f32.mul (local.get $ax) (local.get $by)) (f32.mul (local.get $ay) (local.get $bx))) (local.get $nz))
        )
      )
    )

    (local.set $v0 (call $push_vert (local.get $x0) (local.get $y0) (local.get $z0) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))
    (local.set $v1 (call $push_vert (local.get $x1) (local.get $y1) (local.get $z1) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))
    (local.set $v2 (call $push_vert (local.get $x2) (local.get $y2) (local.get $z2) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))
    (local.set $v3 (call $push_vert (local.get $x3) (local.get $y3) (local.get $z3) (local.get $accent) (local.get $nx) (local.get $ny) (local.get $nz) (local.get $rough)))

    (local.set $ic (i32.load (i32.const 164)))
    (local.set $addr (i32.add (i32.const 951296) (i32.shl (local.get $ic) (i32.const 1))))
    (if (f32.gt (local.get $dot) (f32.const 0.0))
      (then
        (i32.store16 offset=0 (local.get $addr) (local.get $v0))
        (i32.store16 offset=2 (local.get $addr) (local.get $v1))
        (i32.store16 offset=4 (local.get $addr) (local.get $v2))
        (i32.store16 offset=6 (local.get $addr) (local.get $v0))
        (i32.store16 offset=8 (local.get $addr) (local.get $v2))
        (i32.store16 offset=10 (local.get $addr) (local.get $v3))
      )
      (else
        (i32.store16 offset=0 (local.get $addr) (local.get $v0))
        (i32.store16 offset=2 (local.get $addr) (local.get $v3))
        (i32.store16 offset=4 (local.get $addr) (local.get $v2))
        (i32.store16 offset=6 (local.get $addr) (local.get $v0))
        (i32.store16 offset=8 (local.get $addr) (local.get $v2))
        (i32.store16 offset=10 (local.get $addr) (local.get $v1))
      )
    )
    (i32.store (i32.const 164) (i32.add (local.get $ic) (i32.const 6)))
  )

  ;; Side quad (pA, pB, tB, tA) with exact outward normal cross(pB - pA, tA - pA).
  (func $push_side
    (param $ax f32) (param $ay f32) (param $az f32)
    (param $bx f32) (param $by f32) (param $bz f32)
    (param $tbx f32) (param $tby f32) (param $tbz f32)
    (param $tax f32) (param $tay f32) (param $taz f32)
    (param $accent f32) (param $rough f32)
    (local $ux f32) (local $uy f32) (local $uz f32)
    (local $vx f32) (local $vy f32) (local $vz f32)
    (local.set $ux (f32.sub (local.get $bx) (local.get $ax)))
    (local.set $uy (f32.sub (local.get $by) (local.get $ay)))
    (local.set $uz (f32.sub (local.get $bz) (local.get $az)))
    (local.set $vx (f32.sub (local.get $tax) (local.get $ax)))
    (local.set $vy (f32.sub (local.get $tay) (local.get $ay)))
    (local.set $vz (f32.sub (local.get $taz) (local.get $az)))
    (call $push_quad
      (local.get $ax) (local.get $ay) (local.get $az)
      (local.get $bx) (local.get $by) (local.get $bz)
      (local.get $tbx) (local.get $tby) (local.get $tbz)
      (local.get $tax) (local.get $tay) (local.get $taz)
      (f32.sub (f32.mul (local.get $uy) (local.get $vz)) (f32.mul (local.get $uz) (local.get $vy)))
      (f32.sub (f32.mul (local.get $uz) (local.get $vx)) (f32.mul (local.get $ux) (local.get $vz)))
      (f32.sub (f32.mul (local.get $ux) (local.get $vy)) (f32.mul (local.get $uy) (local.get $vx)))
      (local.get $accent) (local.get $rough)
    )
  )

  (func (export "mesh_push_prism")
    (param $cx f32) (param $cy f32) (param $cz f32)
    (param $hx f32) (param $hy f32) (param $hz f32)
    (param $topScaleX f32) (param $topScaleY f32)
    (param $accent f32) (param $rough f32)
    (local $tx f32) (local $ty f32)
    (local $bx0 f32) (local $bx1 f32) (local $by0 f32) (local $by1 f32) (local $bz f32)
    (local $tx0 f32) (local $tx1 f32) (local $ty0 f32) (local $ty1 f32) (local $tz f32)

    (local.set $tx (f32.mul (local.get $hx) (local.get $topScaleX)))
    (local.set $ty (f32.mul (local.get $hy) (local.get $topScaleY)))
    (local.set $bx0 (f32.sub (local.get $cx) (local.get $hx)))
    (local.set $bx1 (f32.add (local.get $cx) (local.get $hx)))
    (local.set $by0 (f32.sub (local.get $cy) (local.get $hy)))
    (local.set $by1 (f32.add (local.get $cy) (local.get $hy)))
    (local.set $bz (f32.sub (local.get $cz) (local.get $hz)))

    (local.set $tx0 (f32.sub (local.get $cx) (local.get $tx)))
    (local.set $tx1 (f32.add (local.get $cx) (local.get $tx)))
    (local.set $ty0 (f32.sub (local.get $cy) (local.get $ty)))
    (local.set $ty1 (f32.add (local.get $cy) (local.get $ty)))
    (local.set $tz (f32.add (local.get $cz) (local.get $hz)))

    ;; Bottom (-Z) & Top (+Z)
    (call $push_quad
      (local.get $bx0) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by1) (local.get $bz)
      (local.get $bx0) (local.get $by1) (local.get $bz)
      (f32.const 0.0) (f32.const 0.0) (f32.const -1.0)
      (local.get $accent) (local.get $rough)
    )
    (call $push_quad
      (local.get $tx0) (local.get $ty0) (local.get $tz)
      (local.get $tx0) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty0) (local.get $tz)
      (f32.const 0.0) (f32.const 0.0) (f32.const 1.0)
      (local.get $accent) (local.get $rough)
    )

    ;; 4 tapered sides
    (call $push_side
      (local.get $bx0) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by0) (local.get $bz)
      (local.get $tx1) (local.get $ty0) (local.get $tz)
      (local.get $tx0) (local.get $ty0) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
    (call $push_side
      (local.get $bx1) (local.get $by0) (local.get $bz)
      (local.get $bx1) (local.get $by1) (local.get $bz)
      (local.get $tx1) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty0) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
    (call $push_side
      (local.get $bx1) (local.get $by1) (local.get $bz)
      (local.get $bx0) (local.get $by1) (local.get $bz)
      (local.get $tx0) (local.get $ty1) (local.get $tz)
      (local.get $tx1) (local.get $ty1) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
    (call $push_side
      (local.get $bx0) (local.get $by1) (local.get $bz)
      (local.get $bx0) (local.get $by0) (local.get $bz)
      (local.get $tx0) (local.get $ty0) (local.get $tz)
      (local.get $tx0) (local.get $ty1) (local.get $tz)
      (local.get $accent) (local.get $rough)
    )
  )
)
