# 2026-12-12 — Fix #5487: Solid, detailed ring rim edge (terrain, horizon skirt, hull)

**Issue:** #5487
**Author:** Antigravity (Gemini)
**Branch:** `antigravity/fix-5487-rim-edge-detail`

## Problem

From Paul's live rim-edge screenshot:
1. At the rim boundary (`|u| -> ±widthM/2`), elevated terrain (e.g. rim spill mountains up to ~2.2 km) ends as a jagged, paper-thin single-sided shell (`cullMode: 'back'`, `skirtDepthM = max(4, edgeM * 0.04)`), exposing hollow underside space and hanging skirt scraps.
2. The outer rim-edge slab / vertical face is a flat, bright, featureless strip (pinched polar horizon-skirt vertices clamped to `u = ±widthM/2` plus untextured slab transition) with no bedrock strata, megastructure alloy plating, structural vertical ribs/buttresses, expansion seams, service ledges, chamfered coping, or shadowed hull underside.

## Investigation & Baseline (Apple Metal 3)

*(Capturing before/after Metal 3 screenshots and pass timings.)*
