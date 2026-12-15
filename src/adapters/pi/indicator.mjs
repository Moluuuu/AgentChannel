const widgetKey = 'agent-channel-indicator';
// Zentui tags its editor factory and metadata row.
const zentuiFactory = Symbol.for('pi-zentui.editor-factory');
const metaMark = '\x1b[28m\x1b[28m';
const separator = ' · ';
const rightInset = 1;

function formatIndicator(theme, { fg, bold = false, text, detail }, compact = false) {
  const label = theme.style(!compact && text ? 'AC' + separator + text : 'AC', { fg, bold });
  return !compact && detail ? label + theme.style(separator + detail, { fg: 'text', bold: false }) : label;
}

function alignIndicator(line, width, theme, presentation, visibleWidth) {
  const content = line.trimEnd();
  const metaStart = content.indexOf(metaMark) + metaMark.length;
  const gap = / {3,}(?=\S)/.exec(content.slice(metaStart));
  const leftEnd = gap ? metaStart + gap.index : content.length;
  const model = content.slice(0, leftEnd);
  const right = gap ? content.slice(leftEnd + gap[0].length) : '';
  const rightWidth = right ? visibleWidth(right) + 2 : 0;
  const remaining = width - rightInset - visibleWidth(model) - rightWidth;
  let status = formatIndicator(theme, presentation);
  if (visibleWidth(status) + 2 > remaining) status = formatIndicator(theme, presentation, true);
  const spaces = remaining - visibleWidth(status);
  if (spaces < 2) return line;
  return model + ' '.repeat(spaces) + (right ? right + '  ' : '') + status + ' '.repeat(rightInset);
}

export function createPiIndicator(visibleWidth) {
  let ui, presentation, originalFactory, wrappedFactory, redraw;
  const clear = () => {
    if (wrappedFactory && ui?.getEditorComponent?.() === wrappedFactory) ui.setEditorComponent(originalFactory);
    ui?.setWidget?.(widgetKey, undefined);
    ui = presentation = originalFactory = wrappedFactory = redraw = undefined;
  };
  const paint = () => {
    if (!ui || !presentation) return;
    const factory = ui.getEditorComponent?.();
    if (visibleWidth && factory?.[zentuiFactory]) {
      if (factory !== wrappedFactory) {
        originalFactory = factory;
        wrappedFactory = Object.assign((tui, ...args) => {
          const editor = factory(tui, ...args);
          const render = editor.render.bind(editor);
          redraw = () => tui.requestRender();
          editor.render = width => {
            const lines = render(width);
            const index = lines.findIndex(line => line.includes(metaMark));
            if (index < 0 || !presentation) return lines;
            const result = [...lines];
            result[index] = alignIndicator(lines[index], width, ui.theme, presentation, visibleWidth);
            return result;
          };
          return editor;
        }, factory);
        ui.setWidget?.(widgetKey, undefined);
        ui.setEditorComponent(wrappedFactory);
      }
      redraw?.();
      return;
    }
    wrappedFactory = originalFactory = redraw = undefined;
    const style = presentation;
    ui.setWidget?.(widgetKey, (_tui, theme) => ({
      render: () => [formatIndicator(theme, style)],
      invalidate() {},
    }), { placement: 'belowEditor' });
  };
  return {
    clear, paint,
    set(nextUi, nextPresentation) {
      if (ui && ui !== nextUi) clear();
      ui = nextUi;
      presentation = nextPresentation;
      paint();
    },
  };
}
