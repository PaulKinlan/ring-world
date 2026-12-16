;; Hand-written zero-import IEEE-754 f64 WAT/WASM physics kernel for
;; `packages/sim/src/hydro-skimmer/model.ts` (`solveRiverSkimRun`, Refs #173 Mechanic #5).
;;
;; Invariants:
;; - Strictly <= 4,096 bytes compiled `.wasm` (synchronous main-thread / Worker / Worklet compile).
;; - Zero imports, static 1-page (65,536 B) memory, zero `memory.grow`.
;; - Register-resident evaluation globals for zero memory traffic inside the midpoint loop.
;; - Exact parity with pure-TS `solveRiverSkimRun` (native IEEE-754 `f64.sqrt`, overflow-safe
;;   `$hypot2`, displacement/planing/foil-borne lift regimes, cavitation drag surge, Coriolis
;;   lateral load, rim-cascade mist-thermal glider handoff, and strided sample downsampling).
;;
;; Static 1-page memory layout (65,536 bytes):
;;   [0..255]     Input parameters (`32 x f64`, slots 0..20 used):
;;     0:  radiusM              7:  rideSign (+1/-1)     14: foilAreaM2
;;     1:  g0                   8:  currentSpeed         15: foilClMax
;;     2:  initialSpeed         9:  flowS                16: foilDepthM
;;     3:  startHeightM        10:  flowU                17: cavitationIndex
;;     4:  durationS           11:  slopeGrade           18: hullAreaM2
;;     5:  dt                  12:  cascadeUpdraft       19: aeroDragAreaM2
;;     6:  thrustN             13:  massKg               20: gliderLaunch1GMps
;;   [256..511]   Output summary (`32 x f64`, slots 32..46 used):
;;     32: timeS               37: foilTakeoffTimeS      42: peakCoriolisAccelMps2
;;     33: distanceM           38: foilTimeS             43: minFoilDragDropRatio
;;     34: finalSpeedMps       39: cavitated (0/1)       44: totalPropulsionWorkJ
;;     35: peakSpeedMps        40: gliderHandoff (0/1)   45: totalWakeEnergyJ
;;     36: finalRegime (0/1/2) 41: peakGliderClimbRate   46: finalHeightM
;;   [512..9727]  Downsampled trajectory samples (`<= 128` samples, stride `72 B` = `9 x f64`):
;;     +0:  timeS              +24: waterRelativeSpeed   +48: totalDragForceN
;;     +8:  distanceM          +32: regime (0/1/2)       +56: wakePowerW
;;     +16: groundSpeedMps     +40: foilFraction         +64: gliderHandoffReady (0/1)

(module
  (memory (export "memory") 1 1)

  ;; Register-resident outputs from `$eval_state` (zero heap or linear-memory traffic).
  (global $e_regime (mut i32) (i32.const 0))
  (global $e_foil_frac (mut f64) (f64.const 0.0))
  (global $e_hull_drag (mut f64) (f64.const 0.0))
  (global $e_foil_drag (mut f64) (f64.const 0.0))
  (global $e_aero_drag (mut f64) (f64.const 0.0))
  (global $e_total_drag (mut f64) (f64.const 0.0))
  (global $e_drag_drop_ratio (mut f64) (f64.const 1.0))
  (global $e_downhill_assist (mut f64) (f64.const 0.0))
  (global $e_wake_power (mut f64) (f64.const 0.0))
  (global $e_cavitating (mut i32) (i32.const 0))
  (global $e_coriolis_lat (mut f64) (f64.const 0.0))
  (global $e_glider_ready (mut i32) (i32.const 0))
  (global $e_glider_climb (mut f64) (f64.const 0.0))

  ;; Loop-invariant configuration globals loaded once at start of `solve_run`.
  (global $c_radius_m (mut f64) (f64.const 0.0))
  (global $c_omega (mut f64) (f64.const 0.0))
  (global $c_dir_2 (mut v128) (v128.const f64x2 0.0 0.0))
  (global $c_cur_2 (mut v128) (v128.const f64x2 0.0 0.0))
  (global $c_slope_grade (mut f64) (f64.const 0.0))
  (global $c_cascade_updraft (mut f64) (f64.const 0.0))
  (global $c_mass_kg (mut f64) (f64.const 0.0))
  (global $c_foil_area (mut f64) (f64.const 0.0))
  (global $c_lift_denom (mut f64) (f64.const 0.0))
  (global $c_foil_depth (mut f64) (f64.const 0.0))
  (global $c_cav_denom (mut f64) (f64.const 0.0))
  (global $c_hull_area (mut f64) (f64.const 0.0))
  (global $c_aero_drag_area (mut f64) (f64.const 0.0))
  (global $c_glider_launch_1g (mut f64) (f64.const 0.0))

  ;; Paired overflow-safe 2D Euclidean norm for two (a, b) vectors in f64x2.
  (func $hypot2_2 (param $a v128) (param $b v128) (result v128)
    (local $ax v128) (local $bx v128) (local $m v128) (local $nz v128) (local $sm v128)
    (local $ra v128) (local $rb v128) (local $res v128)
    (local.set $ax (f64x2.abs (local.get $a)))
    (local.set $bx (f64x2.abs (local.get $b)))
    (local.set $m (f64x2.max (local.get $ax) (local.get $bx)))
    (local.set $nz (f64x2.gt (local.get $m) (f64x2.splat (f64.const 0.0))))
    (local.set $sm (v128.bitselect (local.get $m) (f64x2.splat (f64.const 1.0)) (local.get $nz)))
    (local.set $ra (f64x2.div (local.get $ax) (local.get $sm)))
    (local.set $rb (f64x2.div (local.get $bx) (local.get $sm)))
    (local.set $res
      (f64x2.mul (local.get $sm)
        (f64x2.sqrt (f64x2.add (f64x2.mul (local.get $ra) (local.get $ra)) (f64x2.mul (local.get $rb) (local.get $rb))))
      )
    )
    (v128.and (local.get $res) (local.get $nz))
  )

  ;; Paired 2-lane smoothstep on [0, 1] matching TS `smoothstep01` (NaN -> 0) in f64x2.
  (func $smoothstep01_2 (param $t v128) (result v128)
    (local $c v128) (local $fin v128)
    (local.set $fin (f64x2.eq (local.get $t) (local.get $t)))
    (local.set $c
      (f64x2.min (f64x2.splat (f64.const 1.0))
        (f64x2.max (f64x2.splat (f64.const 0.0)) (v128.and (local.get $t) (local.get $fin)))
      )
    )
    (f64x2.mul (f64x2.mul (local.get $c) (local.get $c))
      (f64x2.sub (f64x2.splat (f64.const 3.0)) (f64x2.mul (f64x2.splat (f64.const 2.0)) (local.get $c)))
    )
  )

  ;; Evaluates instantaneous hydrofoil lift, drag, cavitation, and (when `$full != 0`)
  ;; Coriolis lateral acceleration, wake power, drag-drop ratio, and rim-cascade glider handoff.
  (func $eval_state (param $v f64) (param $height_m f64) (param $full i32)
    (local $vel2 v128)
    (local $rel2 v128)
    (local $speeds2 v128)
    (local $q2 v128)
    (local $blend2 v128)
    (local $vel_s f64)
    (local $r_eff f64)
    (local $v_theta f64)
    (local $g_eff f64)
    (local $ground_speed f64)
    (local $water_rel f64)
    (local $foil_to f64)
    (local $planing_start f64)
    (local $planing_blend f64)
    (local $foil_frac f64)
    (local $regime i32)
    (local $pressure_margin f64)
    (local $cav_speed f64)
    (local $cav_ratio f64)
    (local $cavitating i32)
    (local $cav_excess f64)
    (local $cav_mult f64)
    (local $q_water f64)
    (local $hull_cd f64)
    (local $hull_drag f64)
    (local $foil_drag f64)
    (local $aero_drag f64)
    (local $total_drag f64)
    (local $ref_drag f64)
    (local $glider_launch f64)
    (local $glider_ready i32)

    (local.set $vel2 (f64x2.mul (f64x2.splat (local.get $v)) (global.get $c_dir_2)))
    (local.set $rel2 (f64x2.sub (local.get $vel2) (global.get $c_cur_2)))
    (local.set $vel_s (f64x2.extract_lane 0 (local.get $vel2)))

    (local.set $r_eff
      (f64.max (f64.const 1.0) (f64.sub (global.get $c_radius_m) (local.get $height_m)))
    )
    (local.set $v_theta
      (f64.add (f64.mul (global.get $c_omega) (local.get $r_eff)) (local.get $vel_s))
    )
    (local.set $g_eff
      (f64.div (f64.mul (local.get $v_theta) (local.get $v_theta)) (local.get $r_eff))
    )

    ;; speeds2 = [ground_speed, water_rel] computed simultaneously in f64x2
    (local.set $speeds2
      (call $hypot2_2
        (i8x16.shuffle 0 1 2 3 4 5 6 7 16 17 18 19 20 21 22 23 (local.get $vel2) (local.get $rel2))
        (i8x16.shuffle 8 9 10 11 12 13 14 15 24 25 26 27 28 29 30 31 (local.get $vel2) (local.get $rel2))
      )
    )
    (local.set $ground_speed (f64x2.extract_lane 0 (local.get $speeds2)))
    (local.set $water_rel (f64x2.extract_lane 1 (local.get $speeds2)))

    ;; Foil takeoff speed: sqrt(2 * m * g_eff / (rho_w * A_foil * Cl_max))
    (if (f64.gt (local.get $g_eff) (f64.const 0.0))
      (then
        (local.set $foil_to
          (f64.sqrt
            (f64.div
              (f64.mul (f64.mul (f64.const 2.0) (global.get $c_mass_kg)) (local.get $g_eff))
              (global.get $c_lift_denom)
            )
          )
        )
      )
      (else
        (local.set $foil_to (f64.const 0.0))
      )
    )

    ;; Planing & foil-borne smoothstep blends evaluated together in f64x2
    (if (f64.gt (local.get $foil_to) (f64.const 1e-6))
      (then
        (local.set $planing_start (f64.mul (f64.const 0.55) (local.get $foil_to)))
        (local.set $blend2
          (call $smoothstep01_2
            (f64x2.div
              (f64x2.sub
                (f64x2.splat (local.get $water_rel))
                (f64x2.mul (f64x2.splat (local.get $foil_to)) (v128.const f64x2 0.55 0.85))
              )
              (f64x2.max
                (f64x2.replace_lane 1
                  (f64x2.splat (f64.sub (local.get $foil_to) (local.get $planing_start)))
                  (f64.mul (f64.const 0.3) (local.get $foil_to))
                )
                (f64x2.splat (f64.const 1e-3))
              )
            )
          )
        )
        (local.set $planing_blend (f64x2.extract_lane 0 (local.get $blend2)))
        (local.set $foil_frac (f64x2.extract_lane 1 (local.get $blend2)))
      )
      (else
        (local.set $planing_blend (f64.const 1.0))
        (local.set $foil_frac (f64.const 1.0))
      )
    )

    ;; Regime classification: 0 = displacement, 1 = planing, 2 = foil-borne
    (local.set $regime (i32.const 0))
    (if (f64.ge (local.get $foil_frac) (f64.const 0.85))
      (then (local.set $regime (i32.const 2)))
      (else
        (if (f64.ge (local.get $planing_blend) (f64.const 0.2))
          (then (local.set $regime (i32.const 1)))
        )
      )
    )

    ;; Foil cavitation onset & drag surge
    (local.set $pressure_margin
      (f64.max
        (f64.const 1000.0)
        (f64.sub
          (f64.add
            (f64.const 101325.0)
            (f64.mul (f64.mul (f64.const 1000.0) (local.get $g_eff)) (global.get $c_foil_depth))
          )
          (f64.const 2338.0)
        )
      )
    )
    (local.set $cav_speed
      (f64.sqrt (f64.div (f64.mul (f64.const 2.0) (local.get $pressure_margin)) (global.get $c_cav_denom)))
    )
    (if (f64.gt (local.get $cav_speed) (f64.const 1e-6))
      (then (local.set $cav_ratio (f64.div (local.get $water_rel) (local.get $cav_speed))))
      (else (local.set $cav_ratio (f64.const 0.0)))
    )
    (local.set $cavitating (f64.gt (local.get $water_rel) (local.get $cav_speed)))
    (local.set $cav_excess (f64.max (f64.const 0.0) (f64.sub (local.get $cav_ratio) (f64.const 1.0))))
    (local.set $cav_mult
      (f64.add (f64.const 1.0) (f64.mul (f64.const 1.8) (f64.mul (local.get $cav_excess) (local.get $cav_excess))))
    )

    ;; Hydrodynamic & aerodynamic dynamic pressures in f64x2: q2 = [q_aero, q_water]
    (local.set $q2 (f64x2.mul (v128.const f64x2 0.6125 500.0) (f64x2.mul (local.get $speeds2) (local.get $speeds2))))
    (local.set $q_water (f64x2.extract_lane 1 (local.get $q2)))
    (local.set $hull_cd
      (f64.add (f64.const 0.055) (f64.mul (f64.sub (f64.const 0.032) (f64.const 0.055)) (local.get $planing_blend)))
    )
    (local.set $hull_drag
      (f64.mul
        (f64.mul (f64.mul (local.get $q_water) (global.get $c_hull_area)) (local.get $hull_cd))
        (f64.sub (f64.const 1.0) (local.get $foil_frac))
      )
    )
    (local.set $foil_drag
      (f64.mul
        (f64.mul
          (f64.mul (f64.mul (local.get $q_water) (global.get $c_foil_area)) (f64.const 0.022))
          (f64.add (f64.const 0.25) (f64.mul (f64.const 0.75) (local.get $foil_frac)))
        )
        (local.get $cav_mult)
      )
    )
    (local.set $aero_drag
      (f64.mul (f64x2.extract_lane 0 (local.get $q2)) (global.get $c_aero_drag_area))
    )

    ;; Force terms required by both Stage 1 and Stage 2 of midpoint integration
    (global.set $e_hull_drag (local.get $hull_drag))
    (global.set $e_foil_drag (local.get $foil_drag))
    (global.set $e_aero_drag (local.get $aero_drag))
    (global.set $e_downhill_assist
      (f64.mul (f64.mul (global.get $c_mass_kg) (local.get $g_eff)) (global.get $c_slope_grade))
    )

    (if (i32.eqz (local.get $full))
      (then (return))
    )

    ;; Full Stage 2 telemetry outputs (regime, drag-drop ratio, wake, Coriolis, glider handoff)
    (local.set $total_drag (f64.add (f64.add (local.get $hull_drag) (local.get $foil_drag)) (local.get $aero_drag)))
    (local.set $ref_drag
      (f64.add
        (f64.mul (f64.mul (local.get $q_water) (global.get $c_hull_area)) (f64.const 0.055))
        (local.get $aero_drag)
      )
    )
    (local.set $glider_launch
      (f64.mul
        (global.get $c_glider_launch_1g)
        (f64.sqrt (f64.max (f64.const 0.05) (f64.div (local.get $g_eff) (f64.const 9.80665))))
      )
    )
    (local.set $glider_ready
      (i32.and
        (i32.and
          (f64.ge (local.get $foil_frac) (f64.const 0.75))
          (f64.ge (local.get $ground_speed) (local.get $glider_launch))
        )
        (i32.and
          (f64.ge (global.get $c_cascade_updraft) (f64.const 3.0))
          (i32.eqz (local.get $cavitating))
        )
      )
    )

    (global.set $e_regime (local.get $regime))
    (global.set $e_foil_frac (local.get $foil_frac))
    (global.set $e_total_drag (local.get $total_drag))
    (if (f64.gt (local.get $ref_drag) (f64.const 1e-6))
      (then (global.set $e_drag_drop_ratio (f64.div (local.get $total_drag) (local.get $ref_drag))))
      (else (global.set $e_drag_drop_ratio (f64.const 1.0)))
    )
    (global.set $e_wake_power
      (f64.mul
        (f64.mul (local.get $hull_drag) (local.get $water_rel))
        (f64.sub (f64.const 1.0) (f64.mul (f64.const 0.82) (local.get $foil_frac)))
      )
    )
    (global.set $e_cavitating (local.get $cavitating))
    (global.set $e_coriolis_lat
      (f64.mul (f64.mul (f64.const 2.0) (global.get $c_omega)) (local.get $ground_speed))
    )
    (global.set $e_glider_ready (local.get $glider_ready))
    (if (local.get $glider_ready)
      (then
        (global.set $e_glider_climb
          (f64.max
            (f64.const 0.0)
            (f64.add
              (f64.sub (global.get $c_cascade_updraft) (f64.const 1.4))
              (f64.mul (f64.const 0.15) (f64.sub (local.get $ground_speed) (local.get $glider_launch)))
            )
          )
        )
      )
      (else
        (global.set $e_glider_climb (f64.const 0.0))
      )
    )
  )

  ;; Runs midpoint integration for `$steps` (`1..2000`) and writes up to `$sample_cap` (`0..128`)
  ;; strided samples into static memory starting at byte `512`. Returns written sample count,
  ;; or `-1` on invalid parameters.
  (func (export "solve_run") (param $steps i32) (param $sample_cap i32) (result i32)
    (local $radius_m f64)
    (local $g0 f64)
    (local $v f64)
    (local $height_m f64)
    (local $dt f64)
    (local $thrust_n f64)
    (local $ride_sign f64)
    (local $current_speed f64)
    (local $flow_s f64)
    (local $flow_u f64)
    (local $slope_grade f64)
    (local $mass_kg f64)
    (local $foil_area f64)
    (local $foil_cl_max f64)
    (local $cav_index f64)
    (local $lift_denom f64)
    (local $cav_denom f64)
    (local $signed_current f64)
    (local $pos_thrust f64)

    ;; Accumulated trajectory state
    (local $time_s f64)
    (local $distance_m f64)
    (local $peak_speed f64)
    (local $foil_takeoff_time f64)
    (local $foil_time_s f64)
    (local $cavitated i32)
    (local $glider_achieved i32)
    (local $peak_glider_climb f64)
    (local $peak_coriolis f64)
    (local $min_drag_drop f64)
    (local $prop_work_j f64)
    (local $wake_energy_j f64)

    ;; Step scratch
    (local $i i32)
    (local $v_rel_signed f64)
    (local $water_drag_mag f64)
    (local $water_drag_along f64)
    (local $accel f64)
    (local $v_mid f64)
    (local $v_next f64)
    (local $ds f64)
    (local $water_rel_next f64)

    ;; Sample downsampling state
    (local $record_all i32)
    (local $sample_out i32)
    (local $next_sample_idx i32)
    (local $sample_ptr i32)
    (local $steps_m1_f f64)
    (local $cap_m1_f f64)

    ;; Clamp loop bounds safely within static 1-page memory
    (if (i32.lt_s (local.get $steps) (i32.const 1))
      (then (return (i32.const -1)))
    )
    (if (i32.gt_s (local.get $steps) (i32.const 2000))
      (then (local.set $steps (i32.const 2000)))
    )
    (if (i32.lt_s (local.get $sample_cap) (i32.const 0))
      (then (local.set $sample_cap (i32.const 0)))
    )
    (if (i32.gt_s (local.get $sample_cap) (i32.const 128))
      (then (local.set $sample_cap (i32.const 128)))
    )

    ;; Load inputs from [0..168]
    (local.set $radius_m (f64.load offset=0 (i32.const 0)))
    (local.set $g0 (f64.load offset=8 (i32.const 0)))
    (local.set $v (f64.max (f64.const 0.0) (f64.load offset=16 (i32.const 0))))
    (local.set $height_m (f64.load offset=24 (i32.const 0)))
    (local.set $dt (f64.load offset=40 (i32.const 0)))
    (local.set $thrust_n (f64.load offset=48 (i32.const 0)))
    (local.set $ride_sign (f64.load offset=56 (i32.const 0)))
    (local.set $current_speed (f64.load offset=64 (i32.const 0)))
    (local.set $flow_s (f64.load offset=72 (i32.const 0)))
    (local.set $flow_u (f64.load offset=80 (i32.const 0)))
    (local.set $slope_grade (f64.load offset=88 (i32.const 0)))
    (local.set $mass_kg (f64.load offset=104 (i32.const 0)))
    (local.set $foil_area (f64.load offset=112 (i32.const 0)))
    (local.set $foil_cl_max (f64.load offset=120 (i32.const 0)))
    (local.set $cav_index (f64.load offset=136 (i32.const 0)))

    (local.set $lift_denom (f64.mul (f64.mul (f64.const 1000.0) (local.get $foil_area)) (local.get $foil_cl_max)))
    (local.set $cav_denom (f64.mul (f64.const 1000.0) (local.get $cav_index)))

    ;; Validate positive finite denominators / geometry (NaN-safe via `eqz(gt)` and `ne(x, x)`)
    (if
      (i32.or
        (i32.or
          (i32.or
            (i32.eqz (f64.gt (local.get $radius_m) (f64.const 1.0)))
            (i32.eqz (f64.gt (local.get $g0) (f64.const 0.0)))
          )
          (i32.or
            (i32.eqz (f64.gt (local.get $dt) (f64.const 0.0)))
            (i32.eqz (f64.gt (local.get $mass_kg) (f64.const 0.0)))
          )
        )
        (i32.or
          (i32.or
            (i32.eqz (f64.gt (local.get $lift_denom) (f64.const 0.0)))
            (i32.eqz (f64.gt (local.get $cav_denom) (f64.const 0.0)))
          )
          (i32.or
            (f64.ne (local.get $v) (local.get $v))
            (f64.ne (local.get $height_m) (local.get $height_m))
          )
        )
      )
      (then (return (i32.const -1)))
    )

    ;; Populate loop-invariant globals
    (global.set $c_radius_m (local.get $radius_m))
    (global.set $c_omega
      (f64.div (f64.sqrt (f64.mul (local.get $g0) (local.get $radius_m))) (local.get $radius_m))
    )
    (global.set $c_cur_2
      (f64x2.mul (f64x2.splat (local.get $current_speed))
        (f64x2.replace_lane 1 (f64x2.splat (local.get $flow_s)) (local.get $flow_u))
      )
    )
    (global.set $c_dir_2
      (f64x2.mul (f64x2.splat (local.get $ride_sign))
        (f64x2.replace_lane 1 (f64x2.splat (local.get $flow_s)) (local.get $flow_u))
      )
    )
    (global.set $c_slope_grade (local.get $slope_grade))
    (global.set $c_cascade_updraft (f64.load offset=96 (i32.const 0)))
    (global.set $c_mass_kg (local.get $mass_kg))
    (global.set $c_foil_area (local.get $foil_area))
    (global.set $c_lift_denom (local.get $lift_denom))
    (global.set $c_foil_depth (f64.load offset=128 (i32.const 0)))
    (global.set $c_cav_denom (local.get $cav_denom))
    (global.set $c_hull_area (f64.load offset=144 (i32.const 0)))
    (global.set $c_aero_drag_area (f64.load offset=152 (i32.const 0)))
    (global.set $c_glider_launch_1g (f64.load offset=160 (i32.const 0)))

    (local.set $signed_current (f64.mul (local.get $ride_sign) (local.get $current_speed)))
    (local.set $pos_thrust (f64.max (f64.const 0.0) (local.get $thrust_n)))

    ;; Initialize accumulators
    (local.set $time_s (f64.const 0.0))
    (local.set $distance_m (f64.const 0.0))
    (local.set $peak_speed (local.get $v))
    (local.set $foil_takeoff_time (f64.const -1.0))
    (local.set $foil_time_s (f64.const 0.0))
    (local.set $cavitated (i32.const 0))
    (local.set $glider_achieved (i32.const 0))
    (local.set $peak_glider_climb (f64.const 0.0))
    (local.set $peak_coriolis (f64.const 0.0))
    (local.set $min_drag_drop (f64.const 1.0))
    (local.set $prop_work_j (f64.const 0.0))
    (local.set $wake_energy_j (f64.const 0.0))

    ;; Initialize sample selection matching TS `Math.round((j / (cap - 1)) * (steps - 1))`
    (local.set $sample_out (i32.const 0))
    (local.set $record_all (i32.const 0))
    (local.set $next_sample_idx (i32.const -1))
    (if (i32.ge_s (local.get $sample_cap) (i32.const 2))
      (then
        (if (i32.le_s (local.get $steps) (local.get $sample_cap))
          (then (local.set $record_all (i32.const 1)))
          (else
            (local.set $next_sample_idx (i32.const 0))
            (local.set $steps_m1_f (f64.convert_i32_s (i32.sub (local.get $steps) (i32.const 1))))
            (local.set $cap_m1_f (f64.convert_i32_s (i32.sub (local.get $sample_cap) (i32.const 1))))
          )
        )
      )
    )

    (local.set $i (i32.const 0))
    (block $done
      (loop $step_loop
        (br_if $done (i32.ge_s (local.get $i) (local.get $steps)))

        ;; Stage 1 evaluation at current speed `$v` (forces only)
        (call $eval_state (local.get $v) (local.get $height_m) (i32.const 0))
        (local.set $v_rel_signed (f64.sub (local.get $v) (local.get $signed_current)))
        (local.set $water_drag_mag (f64.add (global.get $e_hull_drag) (global.get $e_foil_drag)))
        (local.set $water_drag_along
          (select
            (local.get $water_drag_mag)
            (f64.neg (local.get $water_drag_mag))
            (f64.ge (local.get $v_rel_signed) (f64.const 0.0))
          )
        )
        (local.set $accel
          (f64.div
            (f64.sub
              (f64.sub
                (f64.add (local.get $thrust_n) (f64.mul (local.get $ride_sign) (global.get $e_downhill_assist)))
                (local.get $water_drag_along)
              )
              (global.get $e_aero_drag)
            )
            (local.get $mass_kg)
          )
        )

        ;; Stage 2 midpoint evaluation at `$v_mid`
        (local.set $v_mid
          (f64.max
            (f64.const 0.0)
            (f64.add (local.get $v) (f64.mul (f64.mul (f64.const 0.5) (local.get $accel)) (local.get $dt)))
          )
        )
        (call $eval_state (local.get $v_mid) (local.get $height_m) (i32.const 1))
        (local.set $v_rel_signed (f64.sub (local.get $v_mid) (local.get $signed_current)))
        (local.set $water_drag_mag (f64.add (global.get $e_hull_drag) (global.get $e_foil_drag)))
        (local.set $water_drag_along
          (select
            (local.get $water_drag_mag)
            (f64.neg (local.get $water_drag_mag))
            (f64.ge (local.get $v_rel_signed) (f64.const 0.0))
          )
        )
        (local.set $accel
          (f64.div
            (f64.sub
              (f64.sub
                (f64.add (local.get $thrust_n) (f64.mul (local.get $ride_sign) (global.get $e_downhill_assist)))
                (local.get $water_drag_along)
              )
              (global.get $e_aero_drag)
            )
            (local.get $mass_kg)
          )
        )

        ;; Midpoint velocity & distance integration
        (local.set $v_next
          (f64.max (f64.const 0.0) (f64.add (local.get $v) (f64.mul (local.get $accel) (local.get $dt))))
        )
        (local.set $ds
          (f64.mul (f64.mul (f64.const 0.5) (f64.add (local.get $v) (local.get $v_next))) (local.get $dt))
        )
        (local.set $height_m
          (f64.max
            (f64.const 0.0)
            (f64.sub (local.get $height_m) (f64.mul (f64.mul (local.get $ride_sign) (local.get $slope_grade)) (local.get $ds)))
          )
        )
        (local.set $time_s (f64.add (local.get $time_s) (local.get $dt)))
        (local.set $distance_m (f64.add (local.get $distance_m) (local.get $ds)))
        (local.set $v (local.get $v_next))

        ;; Energy & peak telemetry accumulation
        (local.set $prop_work_j
          (f64.add
            (local.get $prop_work_j)
            (f64.mul (f64.mul (local.get $pos_thrust) (f64.abs (local.get $v_rel_signed))) (local.get $dt))
          )
        )
        (local.set $wake_energy_j
          (f64.add (local.get $wake_energy_j) (f64.mul (global.get $e_wake_power) (local.get $dt)))
        )
        (if (f64.gt (local.get $v_next) (local.get $peak_speed))
          (then (local.set $peak_speed (local.get $v_next)))
        )
        (if (f64.gt (global.get $e_coriolis_lat) (local.get $peak_coriolis))
          (then (local.set $peak_coriolis (global.get $e_coriolis_lat)))
        )
        (if (i32.eq (global.get $e_regime) (i32.const 2))
          (then
            (local.set $foil_time_s (f64.add (local.get $foil_time_s) (local.get $dt)))
            (if (f64.lt (local.get $foil_takeoff_time) (f64.const 0.0))
              (then (local.set $foil_takeoff_time (local.get $time_s)))
            )
          )
        )
        (if (global.get $e_cavitating)
          (then (local.set $cavitated (i32.const 1)))
        )
        (if (global.get $e_glider_ready)
          (then (local.set $glider_achieved (i32.const 1)))
        )
        (if (f64.gt (global.get $e_glider_climb) (local.get $peak_glider_climb))
          (then (local.set $peak_glider_climb (global.get $e_glider_climb)))
        )
        (if (f64.lt (global.get $e_drag_drop_ratio) (local.get $min_drag_drop))
          (then (local.set $min_drag_drop (global.get $e_drag_drop_ratio)))
        )

        ;; Optional strided sample write (`72 B` per sample starting at byte `512`)
        (if
          (i32.or
            (local.get $record_all)
            (i32.eq (local.get $i) (local.get $next_sample_idx))
          )
          (then
            (if (i32.lt_s (local.get $sample_out) (i32.const 128))
              (then
                (local.set $sample_ptr
                  (i32.add (i32.const 512) (i32.mul (local.get $sample_out) (i32.const 72)))
                )
                (local.set $water_rel_next (f64.abs (f64.sub (local.get $v_next) (local.get $signed_current))))
                (f64.store offset=0 (local.get $sample_ptr) (local.get $time_s))
                (f64.store offset=8 (local.get $sample_ptr) (local.get $distance_m))
                (f64.store offset=16 (local.get $sample_ptr) (local.get $v_next))
                (f64.store offset=24 (local.get $sample_ptr) (local.get $water_rel_next))
                (f64.store offset=32 (local.get $sample_ptr) (f64.convert_i32_s (global.get $e_regime)))
                (f64.store offset=40 (local.get $sample_ptr) (global.get $e_foil_frac))
                (f64.store offset=48 (local.get $sample_ptr) (global.get $e_total_drag))
                (f64.store offset=56 (local.get $sample_ptr) (global.get $e_wake_power))
                (f64.store offset=64 (local.get $sample_ptr) (f64.convert_i32_s (global.get $e_glider_ready)))
                (local.set $sample_out (i32.add (local.get $sample_out) (i32.const 1)))
                (if (i32.eqz (local.get $record_all))
                  (then
                    (if (i32.lt_s (local.get $sample_out) (local.get $sample_cap))
                      (then
                        (local.set $next_sample_idx
                          (i32.trunc_f64_s
                            (f64.floor
                              (f64.add
                                (f64.mul
                                  (f64.div (f64.convert_i32_s (local.get $sample_out)) (local.get $cap_m1_f))
                                  (local.get $steps_m1_f)
                                )
                                (f64.const 0.5)
                              )
                            )
                          )
                        )
                      )
                      (else (local.set $next_sample_idx (i32.const -1)))
                    )
                  )
                )
              )
            )
          )
        )

        (local.set $i (i32.add (local.get $i) (i32.const 1)))
        (br $step_loop)
      )
    )

    ;; Write summary outputs to [256..375] (`f64[32..46]`)
    (f64.store offset=256 (i32.const 0) (local.get $time_s))
    (f64.store offset=264 (i32.const 0) (local.get $distance_m))
    (f64.store offset=272 (i32.const 0) (local.get $v))
    (f64.store offset=280 (i32.const 0) (local.get $peak_speed))
    (f64.store offset=288 (i32.const 0) (f64.convert_i32_s (global.get $e_regime)))
    (f64.store offset=296 (i32.const 0) (local.get $foil_takeoff_time))
    (f64.store offset=304 (i32.const 0) (local.get $foil_time_s))
    (f64.store offset=312 (i32.const 0) (f64.convert_i32_s (local.get $cavitated)))
    (f64.store offset=320 (i32.const 0) (f64.convert_i32_s (local.get $glider_achieved)))
    (f64.store offset=328 (i32.const 0) (local.get $peak_glider_climb))
    (f64.store offset=336 (i32.const 0) (local.get $peak_coriolis))
    (f64.store offset=344 (i32.const 0) (local.get $min_drag_drop))
    (f64.store offset=352 (i32.const 0) (local.get $prop_work_j))
    (f64.store offset=360 (i32.const 0) (local.get $wake_energy_j))
    (f64.store offset=368 (i32.const 0) (local.get $height_m))

    (local.get $sample_out)
  )
)
