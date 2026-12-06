# Obsidian review warnings on styles.css

The plugin page on community.obsidian.md shows two kinds of warnings for `styles.css`:

1. `Avoid !important` (33 places). Fixed in this branch, see "Part A".
2. `Unexpected browser feature "font-size-adjust" is not supported by Obsidian 1.7.4` (14 places). Not changed yet. This file lays out the options for the owner to pick.

## Part A: `!important` removed

The **Override theme fonts** rules (`body.ft-force ...`) used `!important` on every declaration. They now use the same selectors with `:not(#ft-id)` added to `body.ft-force`. No element has that id, so the pseudo-class matches every element, and it adds one id to the selector's specificity. A selector without ids cannot outrank it, wherever it loads. No font rule in Obsidian's `app.css` (checked in 1.15.1) uses an id, and theme font rules usually don't either.

The rules keep their order and their relative specificity, so they resolve against each other as before (headings, emphasis and code over Text, bold italic over bold and italic).

What still wins over the plugin:

- A theme or CSS snippet declaration marked `!important`. Only `!important` beats it. Obsidian itself uses `!important` on fonts only for `.is-text-garbled *` and `.canvas-watermark *`, which the plugin never needs to win. If a user reports a theme like this, the fix that needs no `!important` is to also set the theme's variables (`--font-text-theme`, `--font-interface-theme`, `--font-monospace-theme`) on body when Override is on. That only helps themes whose `!important` rule reads those variables. The fallback stacks in `apply.ts` read `--font-*-theme` themselves, so they would have to drop that link first to avoid a cycle.
- A theme or snippet font rule whose selector has an id and more classes than ours. Not seen in practice, but not checked across themes.

`npm run lint` now also runs `npm run lint:css` (`lint-css.mjs`), which fails on `!important` in `styles.css` outside comments. `test/styles.test.ts` runs the same check under `npm test`. `@eslint/css` with `css/no-important` would be the standard tool, but it is not in the npm cache here, so the check is a 15-line script with no new dependency.

## Part B: replacing `font-size-adjust`

### Facts

- `font-size-adjust` is supported from Chromium 127, all syntaxes (MDN browser-compat-data `css/properties/font-size-adjust.json`; caniuse marks Chrome 118 to 126 as "behind a flag"). Firefox has had it since version 3, Safari since 16.4, and Android WebView follows Chrome.
- Obsidian desktop changelog, installer Electron versions, with Chromium from releases.electronjs.org:

  | Obsidian release | Electron | Chromium |
  | --- | --- | --- |
  | 1.6.5 installer | 30 | 124 |
  | 1.7.4 | 31.6 | 126 |
  | 1.7.5 installer | 32 | 128 |
  | 1.8.3 | 33.3 | 130 |
  | 1.8.9 installer | 34 | 132 |
  | 1.9.10 installer | 37 | 138 |
  | 1.11.4 installer | 39 | 142 |
  | 1.13.4 installer | 43 | 150 |

- So the reviewer's "Obsidian 1.7.4" is the last release on Chromium 126, the last one without `font-size-adjust`.
- On desktop, the Electron version comes from the installer, not from the app version. Obsidian updates the app in place but the installer only when the user downloads a new one. A user can run app 1.8.7 or 1.16 on a 1.7.4 or older installer. `minAppVersion` checks the app version only, so it cannot promise Chromium 127.

### What users on `minAppVersion: 1.8.7` get today

- Installer 1.7.5 or newer (Chromium 128+): x-height matching and manual sizes work.
- Installer 1.7.4 or older (Chromium 126 or older): Chromium drops every `font-size-adjust` declaration. Fonts still apply, but at their natural size: **Match x-height of mixed fonts** and the **Size** slider do nothing, in notes and in the settings preview (`note.ts` and `settings.ts` set `fontSizeAdjust` inline). Nothing warns the user.
- Mobile: iOS 16.4+ and Android with a current WebView work.

### Option 1: scale `font-size` from JS

The measured ratio stays (the `100ex` box in `main.ts`). Each slot gets a scale instead of an adjust value: `scale = adjust / ratio(own font)`, that is the manual size, or `ratio(Text) * textSize / ratio(own)` for x-height matching. `sizeAdjust()` returns it with a one-line change.

Where `em` breaks:

- `font-size-adjust` does not compound: a nested element computes it against its own font. `font-size` in `em` compounds. Text's scale on `.markdown-rendered` reaches headings, whose `--h1-size` is `1.618em` of the parent. Today `ft-sized` resets headings to their own adjust or `none`. With `font-size`, each heading rule needs `calc(var(--h1-size) * var(--ft-h1-scale, 1) / var(--ft-text-scale, 1))`, and the same for code blocks.
- In the editor, `.HyperMD-header-1` (the line) and `.cm-header-1` (spans in it) both get `font-size: var(--h1-size)`. The scale may only go on one of them, or the spans get it squared.
- Nested emphasis: `<strong><em>` gets bold's scale times bold italic's. The bold italic rule has to divide by its parent's scale. Inline code reads `--code-size`, so its rule must scale that, not `1em`.
- Interface: Obsidian sizes the UI in px variables (`--font-ui-medium: 15px`, `--font-ui-small: 13px`, ...), so a scale on body changes almost nothing. Interface size would have to rescale every `--font-ui-*` variable, and themes that redefine them would undo it.
- Fallback glyphs: `font-size-adjust` sizes each fallback font to the same x-height. With `font-size`, glyphs that fall back to the theme font (Cyrillic in a Latin-only font, for example) grow with the scale.
- Line height: `font-size` raises the line box, `font-size-adjust` does too, so no change here.

Work: about 2 days. `slots.ts` (`sizeAdjust` returns scales, tests updated), the size section of `styles.css` rewritten with the division rules above, `note.ts` and `settings.ts` switched to `font-size`, interface variables. Risk: theme-specific heading sizes and nested markup need manual checks in a few themes (default, Minimal, AnuPpuccin). Works on every Chromium, so the feature reaches users on old installers for the first time.

### Option 2: manual size only, no x-height matching

The manual size is also `font-size-adjust` today, so it needs the same `font-size` path and all of Option 1's `em` problems. Only the measuring in `main.ts` and the **Match x-height** toggle go away, and that is the cheap part (`exRatio`, one `measureRatios`). Users lose the headline feature in README ("A handwriting italic next to a monospace text no longer looks tiny") and their saved setting stops doing anything. Saves maybe half a day against Option 1.

### Option 3: keep `font-size-adjust`, raise `minAppVersion`

- The warning stays: the reviewer checks against its own Obsidian 1.7.4 baseline, not `minAppVersion`.
- Raising `minAppVersion` does not guarantee Chromium 127, because the app version and the installer are separate (see Facts). The closest app version to "Chromium 127+" is 1.7.5, and 1.8.7 is already newer.
- Work: none. Cost: the warning remains on the plugin page.

An honest variant of Option 3: keep `font-size-adjust` and, when `CSS.supports('font-size-adjust', '1')` is false, disable **Match x-height** and the **Size** slider with a note to download the latest installer. About an hour of work. It fixes the silent no-op, not the warning.

Moving the rules into a constructed stylesheet in JS would hide the warning from the reviewer without changing what old installers do. Not recommended.

### Recommendation

The warning is a warning: the plugin is already published. If it does not block anything, take Option 3 with the `CSS.supports` note now (an hour, honest to users on old installers), and leave the property in place. If the owner wants the plugin page clean, take Option 1. It is the only option that removes the warning and keeps the feature, at about 2 days of work plus checks in several themes. Option 2 costs nearly as much as Option 1 and drops a feature, so it is not worth it.

### Decision (2026-12-06)

The owner picked the honest variant of Option 3. `font-size-adjust` stays in `styles.css`. When `CSS.supports('font-size-adjust', 'none')` is false in the window that shows the settings (`sizeAdjustSupported()` in `slots.ts`), the plugin warns once per session with a Notice, shows the same text under **Match x-height of mixed fonts**, and disables the **Size** slider in the picker with a hint to download the latest installer. Fonts still apply, at their natural size. Scaling `font-size` from JS (Option 1) is postponed.
