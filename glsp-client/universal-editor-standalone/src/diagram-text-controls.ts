import { EditorContextService } from '@eclipse-glsp/client';
import { Disposable, GModelRoot, GNode, IActionDispatcher } from '@eclipse-glsp/sprotty';
import { DIAGRAM_NOTE_LABEL_TYPE, DiagramTextLabel } from './diagram-text-label-view';
import { DiagramTextHandles } from './diagram-text-handles';
import { SelectedDiagramText, setDiagramTextStyle } from './diagram-text-style-actions';

export function bindDiagramTextControls(editor: EditorContextService, dispatcher: IActionDispatcher): Disposable {
    const form = document.querySelector<HTMLFormElement>('#diagram-text-controls')!;
    const fontSize = form.querySelector<HTMLInputElement>('[name="fontSize"]')!;
    const rotation = form.querySelector<HTMLInputElement>('[name="rotation"]')!;
    const handles = new DiagramTextHandles(editor.clientId, dispatcher);
    let currentRoot: Readonly<GModelRoot> | undefined;
    let displayed: SelectedDiagramText | undefined;

    const refresh = (root: Readonly<GModelRoot> | undefined, selected: readonly string[]): void => {
        currentRoot = root;
        const element = selected.length === 1 ? root?.index.getById(selected[0]) : undefined;
        const label = element instanceof GNode && element.type === 'ecore:diagram-text'
            ? element.children.find(child => child.type === DIAGRAM_NOTE_LABEL_TYPE)
            : element;

        if (editor.isReadonly || !(label instanceof DiagramTextLabel)) {
            form.hidden = true;
            displayed = undefined;
            handles.select();
            return;
        }

        const size = Number(label.args?.fontSize ?? (label.parent.type === 'edge:instance' ? 11 : 12));
        const angle = Number(label.args?.rotation ?? 0);
        if (displayed?.id !== label.id || displayed.fontSize !== size || displayed.rotation !== angle) {
            displayed = { id: label.id, fontSize: size, rotation: angle };
            fontSize.valueAsNumber = size;
            rotation.valueAsNumber = angle;
        }
        form.hidden = false;
        handles.select(displayed);
    };

    const subscriptions = [
        editor.onSelectionChanged(({ root, selectedElements }) => refresh(root, selectedElements)),
        editor.onModelRootChanged(root => refresh(root, editor.get().selectedElementIds)),
        editor.onEditModeChanged(() => refresh(currentRoot, editor.get().selectedElementIds))
    ];

    form.onsubmit = event => {
        event.preventDefault();
        if (!displayed) return;
        const angle = rotation.valueAsNumber % 360;
        rotation.valueAsNumber = angle;
        void dispatcher.dispatch(setDiagramTextStyle({ id: displayed.id, fontSize: fontSize.valueAsNumber, rotation: angle }));
    };

    return {
        dispose: () => {
            subscriptions.forEach(subscription => subscription.dispose());
            handles.dispose();
            form.onsubmit = null;
            form.hidden = true;
        }
    };
}
