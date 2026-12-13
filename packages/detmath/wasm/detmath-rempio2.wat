;; @arcward/detmath Payne-Hanek & Cody-Waite argument reduction module: rempio2.
;; Exports `mem` (shared with detmath-trig.wasm) and `rempio2(x: f64) -> i32`.
;;
;; Bit-for-bit translation of packages/detmath/src/rempio2.ts
;; (FreeBSD msun / fdlibm e_rem_pio2.c + k_rem_pio2.c, Sun Microsystems notice preserved).
;; Strictly <= 4,096 bytes when compiled so synchronous `new WebAssembly.Module` succeeds
;; on browser main threads, Web Workers, and Node without async init.

(module
  ;; 2 pages (128 KiB):
  ;;   0..263:   IPIO2 (66 i32s)
  ;;   264..327: PIO2 (8 f64s)
  ;;   328..343: REM[0..1] (2 f64s)
  ;;   344..367: TX[0..2] (3 f64s)
  ;;   368..527: F[0..19] (20 f64s)
  ;;   528..687: Q[0..19] (20 f64s)
  ;;   688..847: FQ[0..19] (20 f64s)
  ;;   848..927: IQ[0..19] (20 i32s)
  ;;   4096..:   caller bulk Float64Array buffers
  (memory (export "mem") 2 2)

  ;; 2/pi in 24-bit chunks (66 i32s at offset 0)
  (data (i32.const 0)
    "\83\f9\a2\00\44\4e\6e\00\fc\29\15\00\d1\57\27\00\dd\34\f5\00\62\db\c0\00\3c\99\95\00\41\90\43\00\63\51\fe\00\bb\de\ab\00\b7\61\c5\00\3a\6e\24\00\d2\4d\42\00\49\06\e0\00\09\ea\2e\00\1c\92\d1\00\eb\1d\fe\00\29\b1\1c\00\e8\3e\a7\00\f5\35\82\00\44\bb\2e\00\9c\e9\84\00\b4\26\70\00\41\7e\5f\00\d6\91\39\00\53\83\39\00\9c\f4\39\00\8b\5f\84\00\28\f9\bd\00\f8\1f\3b\00\de\ff\97\00\0f\98\05\00\11\2f\ef\00\0a\5a\8b\00\6d\1f\6d\00\cf\7e\36\00\09\cb\27\00\46\4f\b7\00\9e\66\3f\00\2d\ea\5f\00\ba\27\75\00\e5\eb\c7\00\3d\7b\f1\00\f7\39\07\00\92\52\8a\00\fb\6b\ea\00\1f\b1\5f\00\08\5d\8d\00\30\03\56\00\7b\fc\46\00\f0\ab\6b\00\20\bc\cf\00\36\f4\9a\00\e3\a9\1d\00\5e\61\91\00\08\1b\e6\00\85\99\65\00\a0\14\5f\00\8d\40\68\00\80\d8\ff\00\27\73\4d\00\06\06\31\00\ca\56\15\00\c9\a8\73\00\7b\e2\60\00\6b\8c\c0\00"
  )

  ;; pi/2 in 24-bit chunks (8 f64s at offset 264)
  (data (i32.const 264)
    "\00\00\00\40\fb\21\f9\3f\00\00\00\00\2d\44\74\3e\00\00\00\80\98\46\f8\3c\00\00\00\60\51\cc\78\3b\00\00\00\80\83\1b\f0\39\00\00\00\40\20\25\7a\38\00\00\00\80\22\82\e3\36\00\00\00\00\1d\f3\69\35"
  )

  (func $high_word (param $x f64) (result i32)
    (i32.wrap_i64 (i64.shr_u (i64.reinterpret_f64 (local.get $x)) (i64.const 32)))
  )

  (func $low_word (param $x f64) (result i32)
    (i32.wrap_i64 (i64.reinterpret_f64 (local.get $x)))
  )

  (func $from_words (param $hi i32) (param $lo i32) (result f64)
    (f64.reinterpret_i64
      (i64.or
        (i64.shl (i64.extend_i32_u (local.get $hi)) (i64.const 32))
        (i64.extend_i32_u (local.get $lo))
      )
    )
  )

  (func $pow2_normal (param $k i32) (result f64)
    (f64.reinterpret_i64
      (i64.shl (i64.extend_i32_u (i32.add (local.get $k) (i32.const 1023))) (i64.const 52))
    )
  )

  (func $scalbn (param $y f64) (param $n i32) (result f64)
    (if (i32.and (i32.ge_s (local.get $n) (i32.const -1022)) (i32.le_s (local.get $n) (i32.const 1023)))
      (then (return (f64.mul (local.get $y) (call $pow2_normal (local.get $n)))))
    )
    (if (i32.gt_s (local.get $n) (i32.const 1023))
      (then
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1p+1023)))
        (local.set $n (i32.sub (local.get $n) (i32.const 1023)))
        (if (i32.gt_s (local.get $n) (i32.const 1023))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p+1023)))
            (local.set $n (i32.sub (local.get $n) (i32.const 1023)))
            (if (i32.gt_s (local.get $n) (i32.const 1023))
              (then (local.set $n (i32.const 1023)))
            )
          )
        )
      )
      (else
        (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
        (local.set $n (i32.add (local.get $n) (i32.const 969)))
        (if (i32.lt_s (local.get $n) (i32.const -1022))
          (then
            (local.set $y (f64.mul (local.get $y) (f64.const 0x1p-969)))
            (local.set $n (i32.add (local.get $n) (i32.const 969)))
            (if (i32.lt_s (local.get $n) (i32.const -1022))
              (then (local.set $n (i32.const -1022)))
            )
          )
        )
      )
    )
    (f64.mul (local.get $y) (call $pow2_normal (local.get $n)))
  )

  (func $medium (param $x f64) (param $ix i32) (result i32)
    (local $n f64)
    (local $r f64)
    (local $w f64)
    (local $j i32)
    (local $y0 f64)
    (local $i i32)
    (local $t f64)

    (local.set $n (f64.floor (f64.add (f64.mul (local.get $x) (f64.const 0x1.45f306dc9c883p-1)) (f64.const 0.5))))
    (local.set $r (f64.sub (local.get $x) (f64.mul (local.get $n) (f64.const 0x1.921fb54400000p+0))))
    (local.set $w (f64.mul (local.get $n) (f64.const 0x1.0b4611a626331p-34)))
    (local.set $j (i32.shr_s (local.get $ix) (i32.const 20)))
    (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
    (local.set $i (i32.sub (local.get $j) (i32.and (i32.shr_s (call $high_word (local.get $y0)) (i32.const 20)) (i32.const 0x7ff))))
    (if (i32.gt_s (local.get $i) (i32.const 16))
      (then
        (local.set $t (local.get $r))
        (local.set $w (f64.mul (local.get $n) (f64.const 0x1.0b4611a400000p-34)))
        (local.set $r (f64.sub (local.get $t) (local.get $w)))
        (local.set $w
          (f64.sub
            (f64.mul (local.get $n) (f64.const 0x1.13198a2e03707p-65))
            (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))
          )
        )
        (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
        (local.set $i (i32.sub (local.get $j) (i32.and (i32.shr_s (call $high_word (local.get $y0)) (i32.const 20)) (i32.const 0x7ff))))
        (if (i32.gt_s (local.get $i) (i32.const 46))
          (then
            (local.set $t (local.get $r))
            (local.set $w (f64.mul (local.get $n) (f64.const 0x1.13198a2c00000p-65)))
            (local.set $r (f64.sub (local.get $t) (local.get $w)))
            (local.set $w
              (f64.sub
                (f64.mul (local.get $n) (f64.const 0x1.01b839a25204ap-96))
                (f64.sub (f64.sub (local.get $t) (local.get $r)) (local.get $w))
              )
            )
            (local.set $y0 (f64.sub (local.get $r) (local.get $w)))
          )
        )
      )
    )
    (f64.store (i32.const 328) (local.get $y0))
    (f64.store (i32.const 336) (f64.sub (f64.sub (local.get $r) (local.get $y0)) (local.get $w)))
    (i32.trunc_f64_s (local.get $n))
  )

  (func $large (param $x f64) (param $hx i32) (param $ix i32) (result i32)
    (local $e0 i32)
    (local $z f64)
    (local $i i32)
    (local $j i32)
    (local $k i32)
    (local $t i32)
    (local $nx i32)
    (local $jx i32)
    (local $jv i32)
    (local $q0 i32)
    (local $m i32)
    (local $jz i32)
    (local $fw f64)
    (local $fwi i32)
    (local $n i32)
    (local $ih i32)
    (local $carry i32)
    (local $v i32)
    (local $iv i32)

    (local.set $e0 (i32.sub (i32.shr_s (local.get $ix) (i32.const 20)) (i32.const 1046)))
    (local.set $z (call $from_words (i32.sub (local.get $ix) (i32.shl (local.get $e0) (i32.const 20))) (call $low_word (local.get $x))))
    (local.set $i (i32.const 0))
    (block $tx_done
      (loop $tx_lp
        (br_if $tx_done (i32.ge_s (local.get $i) (i32.const 2)))
        (local.set $fw (f64.convert_i32_s (i32.trunc_f64_s (local.get $z))))
        (f64.store (i32.add (i32.const 344) (i32.shl (local.get $i) (i32.const 3))) (local.get $fw))
        (local.set $z (f64.mul (f64.sub (local.get $z) (local.get $fw)) (f64.const 0x1p+24)))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $tx_lp)
      )
    )
    (f64.store (i32.const 360) (local.get $z))
    (local.set $nx (i32.const 3))
    (block $nx_done
      (loop $nx_lp
        (br_if $nx_done (f64.ne (f64.load (i32.add (i32.const 344) (i32.shl (i32.sub (local.get $nx) (i32.const 1)) (i32.const 3)))) (f64.const 0.0)))
        (local.set $nx (i32.sub (local.get $nx) (i32.const 1)))
        (br $nx_lp)
      )
    )

    (local.set $jx (i32.sub (local.get $nx) (i32.const 1)))
    (local.set $jv (i32.div_s (i32.sub (local.get $e0) (i32.const 3)) (i32.const 24)))
    (if (i32.lt_s (local.get $jv) (i32.const 0)) (then (local.set $jv (i32.const 0))))
    (local.set $q0 (i32.sub (local.get $e0) (i32.mul (i32.const 24) (i32.add (local.get $jv) (i32.const 1)))))

    (local.set $j (i32.sub (local.get $jv) (local.get $jx)))
    (local.set $m (i32.add (local.get $jx) (i32.const 4)))
    (local.set $i (i32.const 0))
    (block $f_done
      (loop $f_lp
        (br_if $f_done (i32.gt_s (local.get $i) (local.get $m)))
        (f64.store
          (i32.add (i32.const 368) (i32.shl (local.get $i) (i32.const 3)))
          (if (result f64) (i32.lt_s (local.get $j) (i32.const 0))
            (then (f64.const 0.0))
            (else (f64.convert_i32_s (i32.load (i32.shl (local.get $j) (i32.const 2)))))
          )
        )
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (local.set $j (i32.add (local.get $j) (i32.const 1)))
        (br $f_lp)
      )
    )

    (local.set $i (i32.const 0))
    (block $q_done
      (loop $q_lp
        (br_if $q_done (i32.gt_s (local.get $i) (i32.const 4)))
        (local.set $fw (f64.const 0.0))
        (local.set $k (i32.const 0))
        (block $qk_done
          (loop $qk_lp
            (br_if $qk_done (i32.gt_s (local.get $k) (local.get $jx)))
            (local.set $fw
              (f64.add
                (local.get $fw)
                (f64.mul
                  (f64.load (i32.add (i32.const 344) (i32.shl (local.get $k) (i32.const 3))))
                  (f64.load (i32.add (i32.const 368) (i32.shl (i32.sub (i32.add (local.get $jx) (local.get $i)) (local.get $k)) (i32.const 3))))
                )
              )
            )
            (local.set $k (i32.add (local.get $k) (i32.const 1)))
            (br $qk_lp)
          )
        )
        (f64.store (i32.add (i32.const 528) (i32.shl (local.get $i) (i32.const 3))) (local.get $fw))
        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $q_lp)
      )
    )

    (local.set $jz (i32.const 4))
    (block $compute_done
      (loop $recompute
        (local.set $z (f64.load (i32.add (i32.const 528) (i32.shl (local.get $jz) (i32.const 3)))))
        (local.set $i (i32.const 0))
        (local.set $j (local.get $jz))
        (block $distill_done
          (loop $distill_lp
            (br_if $distill_done (i32.le_s (local.get $j) (i32.const 0)))
            (local.set $fwi (i32.trunc_f64_s (f64.mul (f64.const 0x1p-24) (local.get $z))))
            (i32.store
              (i32.add (i32.const 848) (i32.shl (local.get $i) (i32.const 2)))
              (i32.trunc_f64_s (f64.sub (local.get $z) (f64.mul (f64.const 0x1p+24) (f64.convert_i32_s (local.get $fwi)))))
            )
            (local.set $z
              (f64.add
                (f64.load (i32.add (i32.const 528) (i32.shl (i32.sub (local.get $j) (i32.const 1)) (i32.const 3))))
                (f64.convert_i32_s (local.get $fwi))
              )
            )
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (local.set $j (i32.sub (local.get $j) (i32.const 1)))
            (br $distill_lp)
          )
        )

        (local.set $z (call $scalbn (local.get $z) (local.get $q0)))
        (local.set $z (f64.sub (local.get $z) (f64.mul (f64.const 8.0) (f64.floor (f64.mul (local.get $z) (f64.const 0.125))))))
        (local.set $n (i32.trunc_f64_s (local.get $z)))
        (local.set $z (f64.sub (local.get $z) (f64.convert_i32_s (local.get $n))))
        (local.set $ih (i32.const 0))
        (if (i32.gt_s (local.get $q0) (i32.const 0))
          (then
            (local.set $iv (i32.load (i32.add (i32.const 848) (i32.shl (i32.sub (local.get $jz) (i32.const 1)) (i32.const 2)))))
            (local.set $i (i32.shr_s (local.get $iv) (i32.sub (i32.const 24) (local.get $q0))))
            (local.set $n (i32.add (local.get $n) (local.get $i)))
            (local.set $iv (i32.sub (local.get $iv) (i32.shl (local.get $i) (i32.sub (i32.const 24) (local.get $q0)))))
            (i32.store (i32.add (i32.const 848) (i32.shl (i32.sub (local.get $jz) (i32.const 1)) (i32.const 2))) (local.get $iv))
            (local.set $ih (i32.shr_s (local.get $iv) (i32.sub (i32.const 23) (local.get $q0))))
          )
          (else
            (if (i32.eqz (local.get $q0))
              (then
                (local.set $ih (i32.shr_s (i32.load (i32.add (i32.const 848) (i32.shl (i32.sub (local.get $jz) (i32.const 1)) (i32.const 2)))) (i32.const 23)))
              )
              (else
                (if (f64.ge (local.get $z) (f64.const 0.5)) (then (local.set $ih (i32.const 2))))
              )
            )
          )
        )

        (if (i32.gt_s (local.get $ih) (i32.const 0))
          (then
            (local.set $n (i32.add (local.get $n) (i32.const 1)))
            (local.set $carry (i32.const 0))
            (local.set $i (i32.const 0))
            (block $c_done
              (loop $c_lp
                (br_if $c_done (i32.ge_s (local.get $i) (local.get $jz)))
                (local.set $v (i32.load (i32.add (i32.const 848) (i32.shl (local.get $i) (i32.const 2)))))
                (if (i32.eqz (local.get $carry))
                  (then
                    (if (local.get $v)
                      (then
                        (local.set $carry (i32.const 1))
                        (i32.store (i32.add (i32.const 848) (i32.shl (local.get $i) (i32.const 2))) (i32.sub (i32.const 0x1000000) (local.get $v)))
                      )
                    )
                  )
                  (else
                    (i32.store (i32.add (i32.const 848) (i32.shl (local.get $i) (i32.const 2))) (i32.sub (i32.const 0xffffff) (local.get $v)))
                  )
                )
                (local.set $i (i32.add (local.get $i) (i32.const 1)))
                (br $c_lp)
              )
            )
            (if (i32.eq (local.get $q0) (i32.const 1))
              (then
                (local.set $j (i32.add (i32.const 848) (i32.shl (i32.sub (local.get $jz) (i32.const 1)) (i32.const 2))))
                (i32.store (local.get $j) (i32.and (i32.load (local.get $j)) (i32.const 0x7fffff)))
              )
              (else
                (if (i32.eq (local.get $q0) (i32.const 2))
                  (then
                    (local.set $j (i32.add (i32.const 848) (i32.shl (i32.sub (local.get $jz) (i32.const 1)) (i32.const 2))))
                    (i32.store (local.get $j) (i32.and (i32.load (local.get $j)) (i32.const 0x3fffff)))
                  )
                )
              )
            )
            (if (i32.eq (local.get $ih) (i32.const 2))
              (then
                (local.set $z (f64.sub (f64.const 1.0) (local.get $z)))
                (if (local.get $carry)
                  (then (local.set $z (f64.sub (local.get $z) (call $scalbn (f64.const 1.0) (local.get $q0)))))
                )
              )
            )
          )
        )

        (if (f64.eq (local.get $z) (f64.const 0.0))
          (then
            (local.set $v (i32.const 0))
            (local.set $i (i32.sub (local.get $jz) (i32.const 1)))
            (block $v_done
              (loop $v_lp
                (br_if $v_done (i32.lt_s (local.get $i) (i32.const 4)))
                (local.set $v (i32.or (local.get $v) (i32.load (i32.add (i32.const 848) (i32.shl (local.get $i) (i32.const 2))))))
                (local.set $i (i32.sub (local.get $i) (i32.const 1)))
                (br $v_lp)
              )
            )
            (if (i32.eqz (local.get $v))
              (then
                (local.set $k (i32.const 1))
                (block $k_done
                  (loop $k_lp
                    (br_if $k_done (i32.load (i32.add (i32.const 848) (i32.shl (i32.sub (i32.const 4) (local.get $k)) (i32.const 2)))))
                    (local.set $k (i32.add (local.get $k) (i32.const 1)))
                    (br $k_lp)
                  )
                )
                (local.set $i (i32.add (local.get $jz) (i32.const 1)))
                (block $ext_done
                  (loop $ext_lp
                    (br_if $ext_done (i32.gt_s (local.get $i) (i32.add (local.get $jz) (local.get $k))))
                    (f64.store
                      (i32.add (i32.const 368) (i32.shl (i32.add (local.get $jx) (local.get $i)) (i32.const 3)))
                      (f64.convert_i32_s (i32.load (i32.shl (i32.add (local.get $jv) (local.get $i)) (i32.const 2))))
                    )
                    (local.set $fw (f64.const 0.0))
                    (local.set $t (i32.const 0))
                    (block $et_done
                      (loop $et_lp
                        (br_if $et_done (i32.gt_s (local.get $t) (local.get $jx)))
                        (local.set $fw
                          (f64.add
                            (local.get $fw)
                            (f64.mul
                              (f64.load (i32.add (i32.const 344) (i32.shl (local.get $t) (i32.const 3))))
                              (f64.load (i32.add (i32.const 368) (i32.shl (i32.sub (i32.add (local.get $jx) (local.get $i)) (local.get $t)) (i32.const 3))))
                            )
                          )
                        )
                        (local.set $t (i32.add (local.get $t) (i32.const 1)))
                        (br $et_lp)
                      )
                    )
                    (f64.store (i32.add (i32.const 528) (i32.shl (local.get $i) (i32.const 3))) (local.get $fw))
                    (local.set $i (i32.add (local.get $i) (i32.const 1)))
                    (br $ext_lp)
                  )
                )
                (local.set $jz (i32.add (local.get $jz) (local.get $k)))
                (br $recompute)
              )
            )
            (local.set $jz (i32.sub (local.get $jz) (i32.const 1)))
            (local.set $q0 (i32.sub (local.get $q0) (i32.const 24)))
            (block $chop_done
              (loop $chop_lp
                (br_if $chop_done (i32.load (i32.add (i32.const 848) (i32.shl (local.get $jz) (i32.const 2)))))
                (local.set $jz (i32.sub (local.get $jz) (i32.const 1)))
                (local.set $q0 (i32.sub (local.get $q0) (i32.const 24)))
                (br $chop_lp)
              )
            )
          )
          (else
            (local.set $z (call $scalbn (local.get $z) (i32.sub (i32.const 0) (local.get $q0))))
            (if (f64.ge (local.get $z) (f64.const 0x1p+24))
              (then
                (local.set $fwi (i32.trunc_f64_s (f64.mul (f64.const 0x1p-24) (local.get $z))))
                (i32.store
                  (i32.add (i32.const 848) (i32.shl (local.get $jz) (i32.const 2)))
                  (i32.trunc_f64_s (f64.sub (local.get $z) (f64.mul (f64.const 0x1p+24) (f64.convert_i32_s (local.get $fwi)))))
                )
                (local.set $jz (i32.add (local.get $jz) (i32.const 1)))
                (local.set $q0 (i32.add (local.get $q0) (i32.const 24)))
                (i32.store (i32.add (i32.const 848) (i32.shl (local.get $jz) (i32.const 2))) (local.get $fwi))
              )
              (else
                (i32.store (i32.add (i32.const 848) (i32.shl (local.get $jz) (i32.const 2))) (i32.trunc_f64_s (local.get $z)))
              )
            )
          )
        )

        (local.set $fw (call $scalbn (f64.const 1.0) (local.get $q0)))
        (local.set $i (local.get $jz))
        (block $fp_done
          (loop $fp_lp
            (br_if $fp_done (i32.lt_s (local.get $i) (i32.const 0)))
            (f64.store
              (i32.add (i32.const 528) (i32.shl (local.get $i) (i32.const 3)))
              (f64.mul (local.get $fw) (f64.convert_i32_s (i32.load (i32.add (i32.const 848) (i32.shl (local.get $i) (i32.const 2))))))
            )
            (local.set $fw (f64.mul (local.get $fw) (f64.const 0x1p-24)))
            (local.set $i (i32.sub (local.get $i) (i32.const 1)))
            (br $fp_lp)
          )
        )

        (local.set $i (local.get $jz))
        (block $fq_done
          (loop $fq_lp
            (br_if $fq_done (i32.lt_s (local.get $i) (i32.const 0)))
            (local.set $fw (f64.const 0.0))
            (local.set $k (i32.const 0))
            (block $fqk_done
              (loop $fqk_lp
                (br_if $fqk_done (i32.or (i32.gt_s (local.get $k) (i32.const 4)) (i32.gt_s (local.get $k) (i32.sub (local.get $jz) (local.get $i)))))
                (local.set $fw
                  (f64.add
                    (local.get $fw)
                    (f64.mul
                      (f64.load (i32.add (i32.const 264) (i32.shl (local.get $k) (i32.const 3))))
                      (f64.load (i32.add (i32.const 528) (i32.shl (i32.add (local.get $i) (local.get $k)) (i32.const 3))))
                    )
                  )
                )
                (local.set $k (i32.add (local.get $k) (i32.const 1)))
                (br $fqk_lp)
              )
            )
            (f64.store (i32.add (i32.const 688) (i32.shl (i32.sub (local.get $jz) (local.get $i)) (i32.const 3))) (local.get $fw))
            (local.set $i (i32.sub (local.get $i) (i32.const 1)))
            (br $fq_lp)
          )
        )

        (local.set $fw (f64.const 0.0))
        (local.set $i (local.get $jz))
        (block $c0_done
          (loop $c0_lp
            (br_if $c0_done (i32.lt_s (local.get $i) (i32.const 0)))
            (local.set $fw (f64.add (local.get $fw) (f64.load (i32.add (i32.const 688) (i32.shl (local.get $i) (i32.const 3))))))
            (local.set $i (i32.sub (local.get $i) (i32.const 1)))
            (br $c0_lp)
          )
        )
        (f64.store (i32.const 328) (select (local.get $fw) (f64.neg (local.get $fw)) (i32.eqz (local.get $ih))))
        (local.set $fw (f64.sub (f64.load (i32.const 688)) (local.get $fw)))
        (local.set $i (i32.const 1))
        (block $c1_done
          (loop $c1_lp
            (br_if $c1_done (i32.gt_s (local.get $i) (local.get $jz)))
            (local.set $fw (f64.add (local.get $fw) (f64.load (i32.add (i32.const 688) (i32.shl (local.get $i) (i32.const 3))))))
            (local.set $i (i32.add (local.get $i) (i32.const 1)))
            (br $c1_lp)
          )
        )
        (f64.store (i32.const 336) (select (local.get $fw) (f64.neg (local.get $fw)) (i32.eqz (local.get $ih))))
        (local.set $n (i32.and (local.get $n) (i32.const 7)))
        (br $compute_done)
      )
    )

    (if (i32.lt_s (local.get $hx) (i32.const 0))
      (then
        (f64.store (i32.const 328) (f64.neg (f64.load (i32.const 328))))
        (f64.store (i32.const 336) (f64.neg (f64.load (i32.const 336))))
        (return (i32.sub (i32.const 0) (local.get $n)))
      )
    )
    (local.get $n)
  )

  (func $rem_small (param $x f64) (param $k f64) (result i32)
    (local $z f64)
    (local $r0 f64)
    (local $t f64)
    (local.set $z (f64.sub (local.get $x) (f64.mul (local.get $k) (f64.const 0x1.921fb54400000p+0))))
    (local.set $t (f64.mul (local.get $k) (f64.const 0x1.0b4611a626331p-34)))
    (local.set $r0 (f64.sub (local.get $z) (local.get $t)))
    (f64.store (i32.const 328) (local.get $r0))
    (f64.store (i32.const 336) (f64.sub (f64.sub (local.get $z) (local.get $r0)) (local.get $t)))
    (i32.trunc_f64_s (local.get $k))
  )

  (func (export "rempio2") (param $x f64) (result i32)
    (local $hx i32)
    (local $ix i32)
    (local $pos i32)

    (local.set $hx (call $high_word (local.get $x)))
    (local.set $ix (i32.and (local.get $hx) (i32.const 0x7fffffff)))
    (if (i32.le_s (local.get $ix) (i32.const 0x3fe921fb))
      (then
        (f64.store (i32.const 328) (local.get $x))
        (f64.store (i32.const 336) (f64.const 0.0))
        (return (i32.const 0))
      )
    )
    (local.set $pos (i32.gt_s (local.get $hx) (i32.const 0)))
    (if (i32.le_s (local.get $ix) (i32.const 0x400f6a7a))
      (then
        (if (i32.eq (i32.and (local.get $ix) (i32.const 0xfffff)) (i32.const 0x921fb))
          (then (return (call $medium (local.get $x) (local.get $ix))))
        )
        (if (i32.le_s (local.get $ix) (i32.const 0x4002d97c))
          (then (return (call $rem_small (local.get $x) (select (f64.const 1.0) (f64.const -1.0) (local.get $pos)))))
        )
        (return (call $rem_small (local.get $x) (select (f64.const 2.0) (f64.const -2.0) (local.get $pos))))
      )
    )
    (if (i32.le_s (local.get $ix) (i32.const 0x401c463b))
      (then
        (if (i32.le_s (local.get $ix) (i32.const 0x4015fdbc))
          (then
            (if (i32.eq (local.get $ix) (i32.const 0x4012d97c))
              (then (return (call $medium (local.get $x) (local.get $ix))))
            )
            (return (call $rem_small (local.get $x) (select (f64.const 3.0) (f64.const -3.0) (local.get $pos))))
          )
        )
        (if (i32.eq (local.get $ix) (i32.const 0x401921fb))
          (then (return (call $medium (local.get $x) (local.get $ix))))
        )
        (return (call $rem_small (local.get $x) (select (f64.const 4.0) (f64.const -4.0) (local.get $pos))))
      )
    )
    (if (i32.lt_s (local.get $ix) (i32.const 0x415921fb))
      (then (return (call $medium (local.get $x) (local.get $ix))))
    )
    (call $large (local.get $x) (local.get $hx) (local.get $ix))
  )
)
