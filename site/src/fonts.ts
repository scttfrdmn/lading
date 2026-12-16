// Copyright 2026 Scott Friedman. Licensed under the Apache License, Version 2.0.
/**
 * IBM Plex, self-hosted (SPEC §2, #34): the weights the reference loads from Google
 * Fonts, Latin subset, bundled from the @fontsource packages and served from the site's
 * own origin. Licence: SIL Open Font License 1.1, in /fonts/LICENSE-ibm-plex-*.txt.
 */
import '@fontsource/ibm-plex-sans/latin-400.css';
import '@fontsource/ibm-plex-sans/latin-500.css';
import '@fontsource/ibm-plex-sans/latin-600.css';
import '@fontsource/ibm-plex-mono/latin-400.css';
import '@fontsource/ibm-plex-mono/latin-500.css';
import '@fontsource/ibm-plex-sans-condensed/latin-600.css';

/** The three families and the weights loaded, as the reference's stylesheet uses them. */
export const FONT_FACES = [
  ['IBM Plex Sans', [400, 500, 600]],
  ['IBM Plex Mono', [400, 500]],
  ['IBM Plex Sans Condensed', [600]],
] as const;
