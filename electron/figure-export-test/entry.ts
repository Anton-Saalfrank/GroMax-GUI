// Bundled by main.js into the test page: the real export code, nothing mocked.
import { renderFigure } from '../../src/components/plots/renderFigure'
import { cmToPx, DEFAULT_FIGURE_EXPORT } from '../../src/lib/figureExport'
;(window as any).FX = { renderFigure, cmToPx, DEFAULT_FIGURE_EXPORT }
