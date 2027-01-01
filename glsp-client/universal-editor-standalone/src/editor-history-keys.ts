import { matchesKeystroke } from '@eclipse-glsp/sprotty';

export function getHistoryKey(event: KeyboardEvent): 'undo' | 'redo' | undefined {
    if (event.isComposing || event.defaultPrevented) return undefined;
    if (matchesKeystroke(event, 'KeyZ', 'ctrlCmd')) return 'undo';
    if (matchesKeystroke(event, 'KeyY', 'ctrlCmd') || matchesKeystroke(event, 'KeyZ', 'ctrlCmd', 'shift')) return 'redo';
    return undefined;
}

export function isTextEditing(target: EventTarget | null): boolean {
    return target instanceof Element && !!target.closest('input, textarea, select, [contenteditable]:not([contenteditable="false"])');
}
