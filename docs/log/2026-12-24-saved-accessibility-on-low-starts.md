# 2026-12-24: saved accessibility settings apply on phones and lighter graphics

Issue #7566. Signed `[claude]`.

- Checked in the running game with every setting saved. On a low-quality start (`?q=low`, phones,
  remembered lighter graphics) text size, high contrast, reduced motion, softer flashes, caption
  size, hold-to-toggle, survey aim assist and the one-handed layout were all ignored. The sound
  settings are read separately by the audio code and were not part of the fault.
- Cause: `a11y-settings` is in the `docked-tools` group, which was left off low starts to save
  screen space (#5006). It is the only flag in that group and it also applies the saved settings.
- The group now stays on for low starts. `?flags=no-a11y-settings` still switches it off. On an
  emulated phone with nothing saved, the visible buttons and panels are the same as before.
- Larger text now reaches phones, where it grew the Menu button under the "Turn your phone
  sideways" hint. The hint now leaves room for the button. Measured clear, with no clipped words,
  at text sizes 1, 1.5 and 2 on a 412 px screen and 2 on a 360 px screen.
- Review found that the settings code was bundled with the desktop-only world code. It and its panel
  now have their own small chunk, `a11y-boot`. That also frees `input-boot`, which every page loads and which
  pulled in `world-features` through `a11y-settings/keyboard.ts`.
- Phones still download the world code by two other routes that predate this change: the
  `life-density` option and `craft-models` from `boot-deferred`. Filed separately.
- Emulated phone and software GPU only; not tried on a real phone.
