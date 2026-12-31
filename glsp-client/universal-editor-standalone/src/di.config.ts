/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { createMetamodelDiagramContainer } from './metamodel-diagram-module';
import {
    BringToFrontCommand,
    ConsoleLogger,
    EditMode,
    GLSPManhattanEdgeRouter,
    IDiagramOptions,
    LogLevel,
    STANDALONE_MODULE_CONFIG,
    TYPES,
    accessibilityModule,
    bindOrRebind,
    createDiagramOptionsModule,
    toolPaletteModule
} from '@eclipse-glsp/client';
import { ZOrderElement } from '@eclipse-glsp/sprotty';
import { Container, injectable } from 'inversify';
import { makeLoggerMiddleware } from 'inversify-logger-middleware';
import '../css/diagram.css';
import '../css/ecore-styles.css';
import { getParameters } from './url-parameters';
import { EcoreChangeBoundsManager } from './ecore-change-bounds-manager';
import { InstanceConnectionRouter } from './instance-connection-router';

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

export default function createContainer(options: IDiagramOptions): Container {
    const parameters = getParameters();
    if (parameters.readonly) {
        options.editMode = EditMode.READONLY;
    }
    const container = createMetamodelDiagramContainer(
        createDiagramOptionsModule(options),
        {
            add: [accessibilityModule],
            remove: toolPaletteModule
        },
        STANDALONE_MODULE_CONFIG
    );
    bindOrRebind(container, TYPES.ILogger).to(ConsoleLogger).inSingletonScope();
    bindOrRebind(container, TYPES.LogLevel).toConstantValue(LogLevel.warn);
    bindOrRebind(container, TYPES.IChangeBoundsManager).to(EcoreChangeBoundsManager).inSingletonScope();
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
