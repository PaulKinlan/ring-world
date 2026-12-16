(module
  ;; Zero-import synchronous WASM SIMD crash replay RLE/delta-varint + base64url encoder (#1957, #6791).
  ;; Strictly <= 4,096 B, 0 Relaxed SIMD opcodes; matches TS codec.ts bit-for-bit across all tick formats & binary-search trim.
  ;;
  ;; Memory layout (2 initial pages = 131,072 bytes = 128 KiB; growable cleanly to 64 pages = 4 MiB):
  ;;   0x00080..0x000BF : B64URL alphabet (64 ASCII bytes)
  ;;   0x000C0..0x000CF : B64URL SIMD offset LUT (16 bytes for i8x16.swizzle)
  ;;   0x00100..0x00107 : state [tickBytesLen, startIdx]
  ;;   0x00200..0x041FF : rawBuf (16,384 bytes)
  ;;   0x04200..0x09BFF : strBuf (22,528 bytes)
  ;;   0x10000..        : ticksBuf (32 bytes/tick):
  ;;     +0  u32 hdr   = buttons | ((moveX & 0xff) << 16) | ((moveY & 0xff) << 24)
  ;;     +4  i32 dLookX
  ;;     +8  i32 dLookY
  ;;     +12 i32 dWheel
  ;;     +16 u32 press = dJump | (dFly << 8) | (dSurvey << 16) | (flags << 24)
  ;;                     flags: 1=hasDt, 2=hasMode, 4=modeFly, 8=hasFlySpeed
  ;;     +20 f32 dtS
  ;;     +24 f32 flySpeed
  ;;     +28 i32 pad
  (memory (export "mem") 2 64)

  (data (i32.const 0x00080)
    "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_"
  )
  (data (i32.const 0x000C0)
    "\47\fc\fc\fc\fc\fc\fc\fc\fc\fc\fc\ef\20\41\00\00"
  )

  (func $varuint_len (param $v i32) (result i32)
    (if (result i32) (i32.lt_u (local.get $v) (i32.const 0x80)) (then (i32.const 1))
    (else (if (result i32) (i32.lt_u (local.get $v) (i32.const 0x4000)) (then (i32.const 2))
    (else (if (result i32) (i32.lt_u (local.get $v) (i32.const 0x200000)) (then (i32.const 3))
    (else (if (result i32) (i32.lt_u (local.get $v) (i32.const 0x10000000)) (then (i32.const 4))
    (else (i32.const 5)))))))))
  )

  (func $varsint_len (param $v i32) (result i32)
    (call $varuint_len
      (i32.xor (i32.shl (local.get $v) (i32.const 1)) (i32.shr_s (local.get $v) (i32.const 31)))
    )
  )

  (func $write_varuint (param $ptr i32) (param $v i32) (result i32)
    (local $n i32)
    (local.set $n (local.get $v))
    (loop $lp
      (if (i32.ge_u (local.get $n) (i32.const 0x80))
        (then
          (i32.store8 (local.get $ptr) (i32.or (i32.and (local.get $n) (i32.const 0x7f)) (i32.const 0x80)))
          (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
          (local.set $n (i32.shr_u (local.get $n) (i32.const 7)))
          (br $lp)
        )
      )
    )
    (i32.store8 (local.get $ptr) (local.get $n))
    (i32.add (local.get $ptr) (i32.const 1))
  )

  (func $write_varsint (param $ptr i32) (param $v i32) (result i32)
    (call $write_varuint
      (local.get $ptr)
      (i32.xor (i32.shl (local.get $v) (i32.const 1)) (i32.shr_s (local.get $v) (i32.const 31)))
    )
  )

  ;; Measure exact encoded byte length of ticks[startIdx..tickCount-1] without writing.
  (func $measure_ticks (param $tickCount i32) (param $startIdx i32) (param $initialButtons i32) (result i32)
    (local $len i32)
    (local $prevHdr i32)
    (local $i i32)
    (local $base i32)
    (local $hdr i32)
    (local $dLookX i32)
    (local $dLookY i32)
    (local $dWheel i32)
    (local $press i32)
    (local $run i32)
    (local $rbase i32)
    (local $buttons i32)
    (local $flags i32)
    (local $prevVec v128)

    (local.set $len (call $varuint_len (i32.sub (local.get $tickCount) (local.get $startIdx))))
    (local.set $prevHdr (i32.and (local.get $initialButtons) (i32.const 0xffff)))
    (local.set $i (local.get $startIdx))

    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $tickCount)))
        (local.set $base (i32.add (i32.const 0x10000) (i32.shl (local.get $i) (i32.const 5))))
        (local.set $hdr (i32.load offset=0 (local.get $base)))
        (local.set $dLookX (i32.load offset=4 (local.get $base)))
        (local.set $dLookY (i32.load offset=8 (local.get $base)))
        (local.set $dWheel (i32.load offset=12 (local.get $base)))
        (local.set $press (i32.load offset=16 (local.get $base)))

        (local.set $prevVec (i32x4.replace_lane 0 (v128.const i32x4 0 0 0 0) (local.get $prevHdr)))
        (if
          (i32.and
            (i32x4.all_true
              (i32x4.eq
                (v128.load offset=0 (local.get $base))
                (local.get $prevVec)
              )
            )
            (i32.eqz (i32.and (local.get $press) (i32.const 0x0fffffff)))
          )
          (then
            (local.set $run (i32.const 1))
            (block $end_run
              (loop $run_lp
                (br_if $end_run (i32.ge_s (local.get $run) (i32.const 128)))
                (br_if $end_run (i32.ge_s (i32.add (local.get $i) (local.get $run)) (local.get $tickCount)))
                (local.set $rbase (i32.add (i32.const 0x10000) (i32.shl (i32.add (local.get $i) (local.get $run)) (i32.const 5))))
                (br_if $end_run
                  (i32.eqz
                    (i32.and
                      (i32x4.all_true
                        (i32x4.eq
                          (v128.load offset=0 (local.get $rbase))
                          (local.get $prevVec)
                        )
                      )
                      (i32.eqz (i32.and (i32.load offset=16 (local.get $rbase)) (i32.const 0x0fffffff)))
                    )
                  )
                )
                (local.set $run (i32.add (local.get $run) (i32.const 1)))
                (br $run_lp)
              )
            )
            (local.set $len (i32.add (local.get $len) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (local.get $run)))
            (br $lp)
          )
        )

        (local.set $len (i32.add (local.get $len) (i32.const 1)))
        (local.set $buttons (i32.and (local.get $hdr) (i32.const 0xffff)))
        (if (i32.ne (local.get $buttons) (i32.and (local.get $prevHdr) (i32.const 0xffff)))
          (then (local.set $len (i32.add (local.get $len) (call $varuint_len (local.get $buttons)))))
        )
        (if (i32.ne (i32.and (local.get $hdr) (i32.const 0xffff0000)) (i32.and (local.get $prevHdr) (i32.const 0xffff0000)))
          (then (local.set $len (i32.add (local.get $len) (i32.const 2))))
        )
        (local.set $prevHdr (local.get $hdr))

        (if (i32.or (local.get $dLookX) (local.get $dLookY))
          (then
            (local.set $len
              (i32.add (local.get $len)
                (i32.add (call $varsint_len (local.get $dLookX)) (call $varsint_len (local.get $dLookY)))
              )
            )
          )
        )
        (if (local.get $dWheel)
          (then (local.set $len (i32.add (local.get $len) (call $varsint_len (local.get $dWheel)))))
        )
        (if (i32.and (local.get $press) (i32.const 0x00ffffff))
          (then
            (local.set $len (i32.add (local.get $len) (i32.const 1)))
            (if (i32.and (local.get $press) (i32.const 0xff)) (then (local.set $len (i32.add (local.get $len) (i32.const 1)))))
            (if (i32.and (local.get $press) (i32.const 0xff00)) (then (local.set $len (i32.add (local.get $len) (i32.const 1)))))
            (if (i32.and (local.get $press) (i32.const 0xff0000)) (then (local.set $len (i32.add (local.get $len) (i32.const 1)))))
          )
        )
        (local.set $flags (i32.shr_u (local.get $press) (i32.const 24)))
        (if (i32.and (local.get $flags) (i32.const 1))
          (then (local.set $len (i32.add (local.get $len) (i32.const 4))))
        )
        (if (i32.and (local.get $flags) (i32.const 10))
          (then
            (local.set $len (i32.add (local.get $len) (i32.const 1)))
            (if (i32.and (local.get $flags) (i32.const 8))
              (then (local.set $len (i32.add (local.get $len) (i32.const 4))))
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )
    (local.get $len)
  )

  ;; Write ticks[startIdx..tickCount-1] into memory at outBase, returning bytes written.
  (func $write_ticks (param $tickCount i32) (param $startIdx i32) (param $initialButtons i32) (param $outBase i32) (result i32)
    (local $ptr i32)
    (local $prevHdr i32)
    (local $i i32)
    (local $base i32)
    (local $hdr i32)
    (local $dLookX i32)
    (local $dLookY i32)
    (local $dWheel i32)
    (local $press i32)
    (local $run i32)
    (local $rbase i32)
    (local $mask i32)
    (local $maskPtr i32)
    (local $buttons i32)
    (local $pm i32)
    (local $flags i32)
    (local $mm i32)
    (local $prevVec v128)

    (local.set $ptr (call $write_varuint (local.get $outBase) (i32.sub (local.get $tickCount) (local.get $startIdx))))
    (local.set $prevHdr (i32.and (local.get $initialButtons) (i32.const 0xffff)))
    (local.set $i (local.get $startIdx))

    (block $done
      (loop $lp
        (br_if $done (i32.ge_s (local.get $i) (local.get $tickCount)))
        (local.set $base (i32.add (i32.const 0x10000) (i32.shl (local.get $i) (i32.const 5))))
        (local.set $hdr (i32.load offset=0 (local.get $base)))
        (local.set $dLookX (i32.load offset=4 (local.get $base)))
        (local.set $dLookY (i32.load offset=8 (local.get $base)))
        (local.set $dWheel (i32.load offset=12 (local.get $base)))
        (local.set $press (i32.load offset=16 (local.get $base)))

        (local.set $prevVec (i32x4.replace_lane 0 (v128.const i32x4 0 0 0 0) (local.get $prevHdr)))
        (if
          (i32.and
            (i32x4.all_true
              (i32x4.eq
                (v128.load offset=0 (local.get $base))
                (local.get $prevVec)
              )
            )
            (i32.eqz (i32.and (local.get $press) (i32.const 0x0fffffff)))
          )
          (then
            (local.set $run (i32.const 1))
            (block $end_run
              (loop $run_lp
                (br_if $end_run (i32.ge_s (local.get $run) (i32.const 128)))
                (br_if $end_run (i32.ge_s (i32.add (local.get $i) (local.get $run)) (local.get $tickCount)))
                (local.set $rbase (i32.add (i32.const 0x10000) (i32.shl (i32.add (local.get $i) (local.get $run)) (i32.const 5))))
                (br_if $end_run
                  (i32.eqz
                    (i32.and
                      (i32x4.all_true
                        (i32x4.eq
                          (v128.load offset=0 (local.get $rbase))
                          (local.get $prevVec)
                        )
                      )
                      (i32.eqz (i32.and (i32.load offset=16 (local.get $rbase)) (i32.const 0x0fffffff)))
                    )
                  )
                )
                (local.set $run (i32.add (local.get $run) (i32.const 1)))
                (br $run_lp)
              )
            )
            (i32.store8 (local.get $ptr) (i32.or (i32.const 0x80) (i32.sub (local.get $run) (i32.const 1))))
            (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
            (local.set $i (i32.add (local.get $i) (local.get $run)))
            (br $lp)
          )
        )

        (local.set $maskPtr (local.get $ptr))
        (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
        (local.set $mask (i32.const 0))

        (local.set $buttons (i32.and (local.get $hdr) (i32.const 0xffff)))
        (if (i32.ne (local.get $buttons) (i32.and (local.get $prevHdr) (i32.const 0xffff)))
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 1)))
            (local.set $ptr (call $write_varuint (local.get $ptr) (local.get $buttons)))
          )
        )
        (if (i32.ne (i32.and (local.get $hdr) (i32.const 0xffff0000)) (i32.and (local.get $prevHdr) (i32.const 0xffff0000)))
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 2)))
            (i32.store8 offset=0 (local.get $ptr) (i32.shr_u (local.get $hdr) (i32.const 16)))
            (i32.store8 offset=1 (local.get $ptr) (i32.shr_u (local.get $hdr) (i32.const 24)))
            (local.set $ptr (i32.add (local.get $ptr) (i32.const 2)))
          )
        )
        (local.set $prevHdr (local.get $hdr))

        (if (i32.or (local.get $dLookX) (local.get $dLookY))
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 4)))
            (local.set $ptr (call $write_varsint (local.get $ptr) (local.get $dLookX)))
            (local.set $ptr (call $write_varsint (local.get $ptr) (local.get $dLookY)))
          )
        )
        (if (local.get $dWheel)
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 8)))
            (local.set $ptr (call $write_varsint (local.get $ptr) (local.get $dWheel)))
          )
        )
        (if (i32.and (local.get $press) (i32.const 0x00ffffff))
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 16)))
            (local.set $pm (i32.const 0))
            (if (i32.and (local.get $press) (i32.const 0xff)) (then (local.set $pm (i32.or (local.get $pm) (i32.const 1)))))
            (if (i32.and (local.get $press) (i32.const 0xff00)) (then (local.set $pm (i32.or (local.get $pm) (i32.const 2)))))
            (if (i32.and (local.get $press) (i32.const 0xff0000)) (then (local.set $pm (i32.or (local.get $pm) (i32.const 4)))))
            (i32.store8 (local.get $ptr) (local.get $pm))
            (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
            (if (i32.and (local.get $pm) (i32.const 1))
              (then
                (i32.store8 (local.get $ptr) (i32.and (local.get $press) (i32.const 0xff)))
                (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
              )
            )
            (if (i32.and (local.get $pm) (i32.const 2))
              (then
                (i32.store8 (local.get $ptr) (i32.and (i32.shr_u (local.get $press) (i32.const 8)) (i32.const 0xff)))
                (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
              )
            )
            (if (i32.and (local.get $pm) (i32.const 4))
              (then
                (i32.store8 (local.get $ptr) (i32.and (i32.shr_u (local.get $press) (i32.const 16)) (i32.const 0xff)))
                (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
              )
            )
          )
        )
        (local.set $flags (i32.shr_u (local.get $press) (i32.const 24)))
        (if (i32.and (local.get $flags) (i32.const 1))
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 32)))
            (i32.store align=1 (local.get $ptr) (i32.load offset=20 (local.get $base)))
            (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
          )
        )
        (if (i32.and (local.get $flags) (i32.const 10))
          (then
            (local.set $mask (i32.or (local.get $mask) (i32.const 64)))
            (local.set $mm (i32.const 0))
            (if (i32.and (local.get $flags) (i32.const 2))
              (then
                (local.set $mm (i32.or (local.get $mm) (i32.const 1)))
                (if (i32.and (local.get $flags) (i32.const 4))
                  (then (local.set $mm (i32.or (local.get $mm) (i32.const 2))))
                )
              )
            )
            (if (i32.and (local.get $flags) (i32.const 8))
              (then (local.set $mm (i32.or (local.get $mm) (i32.const 4))))
            )
            (i32.store8 (local.get $ptr) (local.get $mm))
            (local.set $ptr (i32.add (local.get $ptr) (i32.const 1)))
            (if (i32.and (local.get $mm) (i32.const 4))
              (then
                (i32.store align=1 (local.get $ptr) (i32.load offset=24 (local.get $base)))
                (local.set $ptr (i32.add (local.get $ptr) (i32.const 4)))
              )
            )
          )
        )

        (i32.store8 (local.get $maskPtr) (local.get $mask))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $lp)
      )
    )

    (i32.sub (local.get $ptr) (local.get $outBase))
  )

  ;; Binary search startIdx in WASM and write final tick stream to rawBuf[0x00200 + outOffset].
  (func (export "encodeReplayTicks")
    (param $tickCount i32) (param $initialButtons i32) (param $tickBudget i32) (param $outOffset i32)
    (result i32)
    (local $lo i32)
    (local $hi i32)
    (local $mid i32)
    (local $startIdx i32)
    (local $len i32)

    (local.set $startIdx (i32.const 0))
    (local.set $len (call $measure_ticks (local.get $tickCount) (i32.const 0) (local.get $initialButtons)))
    (if (i32.gt_s (local.get $len) (local.get $tickBudget))
      (then
        (local.set $lo (i32.const 1))
        (local.set $hi (local.get $tickCount))
        (block $bs_done
          (loop $bs_lp
            (br_if $bs_done (i32.ge_s (local.get $lo) (local.get $hi)))
            (local.set $mid (i32.shr_u (i32.add (local.get $lo) (local.get $hi)) (i32.const 1)))
            (if (i32.le_s (call $measure_ticks (local.get $tickCount) (local.get $mid) (local.get $initialButtons)) (local.get $tickBudget))
              (then (local.set $hi (local.get $mid)))
              (else (local.set $lo (i32.add (local.get $mid) (i32.const 1))))
            )
            (br $bs_lp)
          )
        )
        (local.set $startIdx (local.get $lo))
      )
    )

    (local.set $len
      (call $write_ticks
        (local.get $tickCount)
        (local.get $startIdx)
        (local.get $initialButtons)
        (i32.add (i32.const 0x00200) (local.get $outOffset))
      )
    )
    (i32.store (i32.const 0x00100) (local.get $len))
    (i32.store (i32.const 0x00104) (local.get $startIdx))
    (local.get $startIdx)
  )

  ;; Encode rawBuf[0..rawLen-1] into base64url ASCII bytes at strBuf[0x04200..]; returns strLen.
  ;; Processes 12 input -> 16 ASCII bytes per iteration via fixed-width SIMD before scalar tail.
  (func (export "encodeBase64Url") (param $rawLen i32) (result i32)
    (local $i i32)
    (local $o i32)
    (local $n i32)
    (local $rem i32)
    (local $lut v128)
    (local $v v128)
    (local $w v128)
    (local $t0 v128)
    (local $t1 v128)
    (local $x v128)

    (local.set $i (i32.const 0))
    (local.set $o (i32.const 0x04200))
    (local.set $lut (v128.load (i32.const 0x000C0)))
    (block $done12
      (loop $lp12
        (br_if $done12 (i32.gt_s (i32.add (local.get $i) (i32.const 16)) (local.get $rawLen)))
        (local.set $v (v128.load offset=0x00200 align=1 (local.get $i)))
        (local.set $w
          (i8x16.shuffle 1 0 2 1 4 3 5 4 7 6 8 7 10 9 11 10 (local.get $v) (local.get $v))
        )
        (local.set $t0 (v128.and (local.get $w) (v128.const i32x4 0x0fc0fc00 0x0fc0fc00 0x0fc0fc00 0x0fc0fc00)))
        (local.set $t0
          (v128.bitselect
            (i16x8.shr_u (local.get $t0) (i32.const 10))
            (i16x8.shr_u (local.get $t0) (i32.const 6))
            (v128.const i32x4 0x0000ffff 0x0000ffff 0x0000ffff 0x0000ffff)
          )
        )
        (local.set $t1
          (i16x8.mul
            (v128.and (local.get $w) (v128.const i32x4 0x003f03f0 0x003f03f0 0x003f03f0 0x003f03f0))
            (v128.const i16x8 16 256 16 256 16 256 16 256)
          )
        )
        (local.set $x (v128.or (local.get $t0) (local.get $t1)))
        (v128.store align=1 (local.get $o)
          (i8x16.add
            (local.get $x)
            (i8x16.swizzle
              (local.get $lut)
              (v128.or
                (i8x16.sub_sat_u (local.get $x) (v128.const i8x16 51 51 51 51 51 51 51 51 51 51 51 51 51 51 51 51))
                (v128.and
                  (i8x16.lt_u (local.get $x) (v128.const i8x16 26 26 26 26 26 26 26 26 26 26 26 26 26 26 26 26))
                  (v128.const i8x16 13 13 13 13 13 13 13 13 13 13 13 13 13 13 13 13)
                )
              )
            )
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 12)))
        (local.set $o (i32.add (local.get $o) (i32.const 16)))
        (br $lp12)
      )
    )
    (block $done3
      (loop $lp3
        (br_if $done3 (i32.gt_s (i32.add (local.get $i) (i32.const 3)) (local.get $rawLen)))
        (local.set $n
          (i32.or
            (i32.or
              (i32.shl (i32.load8_u (i32.add (i32.const 0x00200) (local.get $i))) (i32.const 16))
              (i32.shl (i32.load8_u (i32.add (i32.const 0x00201) (local.get $i))) (i32.const 8))
            )
            (i32.load8_u (i32.add (i32.const 0x00202) (local.get $i)))
          )
        )
        (i32.store8 offset=0 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shr_u (local.get $n) (i32.const 18)) (i32.const 63)))))
        (i32.store8 offset=1 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shr_u (local.get $n) (i32.const 12)) (i32.const 63)))))
        (i32.store8 offset=2 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shr_u (local.get $n) (i32.const 6)) (i32.const 63)))))
        (i32.store8 offset=3 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (local.get $n) (i32.const 63)))))
        (local.set $i (i32.add (local.get $i) (i32.const 3)))
        (local.set $o (i32.add (local.get $o) (i32.const 4)))
        (br $lp3)
      )
    )

    (local.set $rem (i32.sub (local.get $rawLen) (local.get $i)))
    (if (i32.eq (local.get $rem) (i32.const 1))
      (then
        (local.set $n (i32.load8_u (i32.add (i32.const 0x00200) (local.get $i))))
        (i32.store8 offset=0 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shr_u (local.get $n) (i32.const 2)) (i32.const 63)))))
        (i32.store8 offset=1 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shl (local.get $n) (i32.const 4)) (i32.const 63)))))
        (local.set $o (i32.add (local.get $o) (i32.const 2)))
      )
      (else
        (if (i32.eq (local.get $rem) (i32.const 2))
          (then
            (local.set $n
              (i32.or
                (i32.shl (i32.load8_u (i32.add (i32.const 0x00200) (local.get $i))) (i32.const 8))
                (i32.load8_u (i32.add (i32.const 0x00201) (local.get $i)))
              )
            )
            (i32.store8 offset=0 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shr_u (local.get $n) (i32.const 10)) (i32.const 63)))))
            (i32.store8 offset=1 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shr_u (local.get $n) (i32.const 4)) (i32.const 63)))))
            (i32.store8 offset=2 (local.get $o) (i32.load8_u (i32.add (i32.const 0x00080) (i32.and (i32.shl (local.get $n) (i32.const 2)) (i32.const 63)))))
            (local.set $o (i32.add (local.get $o) (i32.const 3)))
          )
        )
      )
    )
    (i32.sub (local.get $o) (i32.const 0x04200))
  )
)
