import type { TaskoidTokens } from './taskoid-tokens.js';

declare module '@mui/material/styles' {
  interface CssThemeVariables {
    enabled: true;
  }

  interface Palette {
    taskoid: TaskoidTokens;
    neutral: Palette['primary'];
  }

  interface PaletteOptions {
    taskoid?: TaskoidTokens;
    neutral?: PaletteOptions['primary'];
  }
}

declare module '@mui/material/Button' {
  interface ButtonPropsColorOverrides {
    neutral: true;
  }
}
