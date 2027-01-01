/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { createMetamodelDiagramContainer } from './metamodel-diagram-module';
import {
    Action,
    BringToFrontCommand,
    ChangeBoundsTool,
    ConsoleLogger,
    DelKeyDeleteTool,
    EditMode,
    EditorContextService,
    GLSPHiddenBoundsUpdater,
    GLSPManhattanEdgeRouter,
    GLSPUndoRedoKeyListener,
    IDiagramOptions,
    LogLevel,
    STANDALONE_MODULE_CONFIG,
    TYPES,
    accessibilityModule,
    bindOrRebind,
    createDiagramOptionsModule,
    toolPaletteModule
} from '@eclipse-glsp/client';
import { GModelElement, RedoAction, UndoAction, ZOrderElement, edgeIntersectionModule } from '@eclipse-glsp/sprotty';
import { Container, inject, injectable } from 'inversify';
import { makeLoggerMiddleware } from 'inversify-logger-middleware';
import '../css/diagram.css';
import '../css/ecore-styles.css';
import { getParameters } from './url-parameters';
import { EcoreChangeBoundsManager, EcoreChangeBoundsTool } from './ecore-change-bounds-manager';
import { InstanceConnectionRouter } from './instance-connection-router';
import { InstanceRouteKeys, InstanceRouteKeyTool } from './instance-route-keys';
import { getHistoryKey, isTextEditing } from './editor-history-keys';

@injectable()
class DiagramHistoryKeys extends GLSPUndoRedoKeyListener {
    @inject(EditorContextService) private readonly editor: EditorContextService;

    override keyDown(_element: GModelElement, event: KeyboardEvent): Action[] {
        if (this.editor.isReadonly || isTextEditing(event.target)) return [];
        const key = getHistoryKey(event);
        if (!key) return [];
        event.preventDefault();
        return [key === 'undo' ? UndoAction.create() : RedoAction.create()];
    }
}

@injectable()
class DiagramBringToFrontCommand extends BringToFrontCommand {
    protected override bringToFront(selection: ZOrderElement): void {
        const { element } = selection;
        const siblings = element.parent.children;
        const firstNote = siblings.findIndex(child => child.type === 'ecore:diagram-text');
        if (firstNote < 0 || element.type === 'ecore:diagram-text') {
            super.bringToFront(selection);
        } else if (this.shouldBringToFront(selection)) {
            const index = siblings.indexOf(element);
            element.parent.move(element, index < firstNote ? firstNote - 1 : firstNote);
        }
    }
}

@injectable()
class DiagramHiddenBoundsUpdater extends GLSPHiddenBoundsUpdater {
    override postUpdate(cause?: Action): void {
        // Measurement returns rendered routes, including automatic corners. Instance edges
        // render from their own bends and endpoint geometry, independently of measurement.
        this.element2route = this.element2route.filter(route =>
            this.root?.index.getById(route.elementId)?.type !== 'edge:instance'
        );
        super.postUpdate(cause);
    }
}

export default function createContainer(options: IDiagramOptions): Container {
    const parameters = getParameters();
    if (parameters.readonly) {
        options.editMode = EditMode.READONLY;
    }
    const container = createMetamodelDiagramContainer(
        createDiagramOptionsModule(options),
        {
            add: [accessibilityModule],
            // These edge views draw continuous paths. The intersection processor only
            // adds annotations, and mutates cached routes on every redraw.
            remove: [toolPaletteModule, edgeIntersectionModule]
        },
        STANDALONE_MODULE_CONFIG
    );
    bindOrRebind(container, TYPES.ILogger).to(ConsoleLogger).inSingletonScope();
    bindOrRebind(container, TYPES.LogLevel).toConstantValue(LogLevel.warn);
    bindOrRebind(container, TYPES.IChangeBoundsManager).to(EcoreChangeBoundsManager).inSingletonScope();
    bindOrRebind(container, ChangeBoundsTool).to(EcoreChangeBoundsTool).inSingletonScope();
    container.bind(InstanceRouteKeys).toSelf().inSingletonScope();
    bindOrRebind(container, DelKeyDeleteTool).to(InstanceRouteKeyTool).inSingletonScope();
    bindOrRebind(container, GLSPUndoRedoKeyListener).to(DiagramHistoryKeys).inSingletonScope();
    bindOrRebind(container, GLSPHiddenBoundsUpdater).to(DiagramHiddenBoundsUpdater).inSingletonScope();
    bindOrRebind(container, BringToFrontCommand).to(DiagramBringToFrontCommand);
    bindOrRebind(container, GLSPManhattanEdgeRouter).to(InstanceConnectionRouter).inSingletonScope();
    container.bind(TYPES.IMarqueeBehavior).toConstantValue({ entireEdge: true, entireElement: true });
    if (parameters.inversifyLog) {
        configureInversifyLogger(container);
    }
    return container;
}

function configureInversifyLogger(container: Container): void {
    const logOptions = {
        request: {
            bindings: {
                activated: true,
                cache: false,
                constraint: false,
                dynamicValue: false,
                factory: false,
                implementationType: true,
                onActivation: false,
                provider: false,
                scope: true,
                serviceIdentifier: true,
                type: false
            },
            serviceIdentifier: true,
            target: {
                metadata: true,
                name: false,
                serviceIdentifier: true
            }
        },
        time: true
    };

    const logger = makeLoggerMiddleware(logOptions);
    container.applyMiddleware(logger);
}
