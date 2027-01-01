import { DefaultModelState, GEdge, GLabel, GModelElement, GModelRoot, GNode } from '@eclipse-glsp/server';
import { Point } from '@eclipse-glsp/protocol';
import { inject, injectable } from 'inversify';
import { createDiagramTextNode, DIAGRAM_TEXT_MODEL_KEY, DIAGRAM_TEXT_TYPE, DiagramText } from './diagram-text';
import { readDiagramTextStyle, setDiagramTextStyle } from './diagram-text-style';
import { InstanceModelStorage } from './instance-model-storage';
import { DEFAULT_ARC_NAME_OFFSET, DEFAULT_INSTANCE_NAME_POSITION, INSTANCE_NAME_LABEL_TYPE, InstanceModel } from './instance-model-types';
import { readRoutingPoints } from './instance-routing-points';

@injectable()
export class EcoreModelState extends DefaultModelState {
    @inject(InstanceModelStorage)
    protected instanceStorage: InstanceModelStorage;

    override updateRoot(root: GModelRoot): void {
        super.updateRoot(root);
        this.syncDiagramPresentation();
    }

    syncDiagramPresentation(): void {
        const root = this.root;
        const key = root?.args?.[DIAGRAM_TEXT_MODEL_KEY];
        if (this.get('viewMode') !== 'instance' || typeof key !== 'string') return;

        const model = this.instanceStorage.getActiveInstanceModel();
        if (model?.metamodelKey !== key) return;

        const cached = this.get<GModelRoot>('gmodel');
        const matchingCache = cached !== root && cached?.args?.[DIAGRAM_TEXT_MODEL_KEY] === key ? cached : undefined;
        this.syncInstanceNameLabels(root, model, matchingCache);
        this.syncInstanceRoutingPoints(root, model, matchingCache);

        const annotations: DiagramText[] = [];
        for (const element of root.children) {
            if (!(element instanceof GNode) || element.type !== DIAGRAM_TEXT_TYPE) continue;
            const label = element.children.find(child => child instanceof GLabel);
            if (label instanceof GLabel && element.position &&
                Number.isFinite(element.position.x) && Number.isFinite(element.position.y)) {
                annotations.push({
                    id: element.id, text: label.text, position: { ...element.position }, textStyle: readDiagramTextStyle(label.args)
                });
            }
        }
        if (annotations.length === 0 && model.diagramTexts.length === 0) return;
        model.diagramTexts = annotations;

        // Some handlers submit the cached graph directly. Keep its parent-free notes in sync
        // with the indexed graph used by GLSP commands, including after undo and redo.
        if (matchingCache) {
            matchingCache.children = [
                ...matchingCache.children.filter(element => element.type !== DIAGRAM_TEXT_TYPE),
                ...annotations.map(createDiagramTextNode)
            ];
        }
    }

    private syncInstanceRoutingPoints(root: GModelRoot, model: InstanceModel, cached?: GModelRoot): void {
        // Instance edges are drawn at graph level, including connections between nested nodes.
        const cachedEdges = new Map(cached?.children.map(element => [element.id, element]));
        for (const edge of root.children) {
            if (!(edge instanceof GEdge) || edge.type !== 'edge:instance') continue;
            const instanceId = edge.args?.instanceId;
            const instance = typeof instanceId === 'string' ? model.instances.get(instanceId) : undefined;
            if (!instance) continue;

            instance.routingPoints = readRoutingPoints(edge.routingPoints);
            const cachedEdge = cachedEdges.get(edge.id);
            if (cachedEdge instanceof GEdge) {
                cachedEdge.routingPoints = instance.routingPoints?.map(({ x, y }) => ({ x, y })) ?? [];
            }
        }
    }

    private syncInstanceNameLabels(root: GModelRoot, model: InstanceModel, cached?: GModelRoot): void {
        const changedLabels = new Map<string, GLabel>();
        const collectLabels = (element: GModelElement): void => {
            const isArc = element instanceof GEdge && element.type === 'edge:instance';
            const instanceId = isArc ? element.args?.instanceId : element.id;
            const instance = typeof instanceId === 'string' ? model.instances.get(instanceId) : undefined;
            const label = instance && element.children.find(child => child.type === INSTANCE_NAME_LABEL_TYPE);
            if (instance && label instanceof GLabel && label.position) {
                const defaultPosition = isArc ? DEFAULT_ARC_NAME_OFFSET : DEFAULT_INSTANCE_NAME_POSITION;
                const oldPosition = instance.nameLabelPosition ?? defaultPosition;
                if (!Point.equals(label.position, oldPosition)) {
                    instance.nameLabelPosition = Point.equals(label.position, defaultPosition)
                        ? undefined : { ...label.position };
                    changedLabels.set(label.id, label);
                }
                const style = readDiagramTextStyle(label.args);
                if (style?.fontSize !== instance.nameLabelStyle?.fontSize || style?.rotation !== instance.nameLabelStyle?.rotation) {
                    instance.nameLabelStyle = style;
                    changedLabels.set(label.id, label);
                }
            }
            element.children.forEach(collectLabels);
        };
        collectLabels(root);
        if (cached && changedLabels.size > 0) {
            const updateCachedLabels = (element: GModelElement): void => {
                const label = changedLabels.get(element.id);
                if (label && element instanceof GLabel) {
                    element.position = { ...label.position };
                    setDiagramTextStyle(element, readDiagramTextStyle(label.args));
                }
                element.children.forEach(updateCachedLabels);
            };
            updateCachedLabels(cached);
        }
    }
}
