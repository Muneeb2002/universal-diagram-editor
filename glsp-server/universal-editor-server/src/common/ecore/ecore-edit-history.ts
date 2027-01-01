import { Action, Operation, SetDirtyStateAction } from '@eclipse-glsp/protocol';
import { ActionHandler, Command, DefaultActionDispatcher, DefaultCommandStack, ModelState } from '@eclipse-glsp/server';
import { inject, injectable } from 'inversify';
import { DiagramPositionStorage } from './diagram-position-storage';
import {
    AddAttributeAction, AddEnumLiteralAction, ChangeClassTypeAction, CreateCustomMetamodelAction,
    CreateEClassAction, CreateEEnumAction, CreateEPackageAction, CreateInstanceAction, CreateInstanceReferenceAction,
    DeleteAttributeAction, DeleteClassAction, DeleteEdgeAction, DeleteEnumLiteralAction, LoadInstanceAction, LoadMetamodelAction,
    RenameClassAction, RenameEnumAction, SetInstanceAttributeAction, UpdateAttributeAction, UpdateEnumLiteralAction,
    UpdateMetamodelPropertiesAction
} from './ecore-actions';
import { EcoreParser } from './ecore-parser';
import type { InstanceConnectionRequest } from './instance-connection-actions';
import { InstanceModelStorage } from './instance-model-storage';
import { MetamodelRegistry } from './metamodel-registry';

const METAMODEL_EDITS = new Set([
    AddAttributeAction.KIND, AddEnumLiteralAction.KIND, ChangeClassTypeAction.KIND, CreateEClassAction.KIND,
    CreateEEnumAction.KIND, CreateEPackageAction.KIND, DeleteAttributeAction.KIND, DeleteClassAction.KIND,
    DeleteEdgeAction.KIND, DeleteEnumLiteralAction.KIND, RenameClassAction.KIND, RenameEnumAction.KIND,
    UpdateAttributeAction.KIND, UpdateEnumLiteralAction.KIND, UpdateMetamodelPropertiesAction.KIND,
    'bidirectionalMultiplicityInputResponse', 'multiplicityInputResponse', 'createEdge'
]);
const INSTANCE_EDITS = new Set([
    CreateInstanceAction.KIND, CreateInstanceReferenceAction.KIND, SetInstanceAttributeAction.KIND, 'moveStackedLane'
]);
const DOCUMENT_LOADS = new Set([CreateCustomMetamodelAction.KIND, LoadMetamodelAction.KIND, LoadInstanceAction.KIND]);
const MAX_EDITS = 80;

interface DocumentScope {
    key: string;
    mode: 'metamodel' | 'instance';
}

interface Edit {
    before: string;
    after: string;
}

interface History {
    edits: Edit[];
    cursor: number;
    savedCursor: number;
}

@injectable()
export class EcoreEditHistory {
    @inject(ModelState) private readonly state: ModelState;
    @inject(MetamodelRegistry) private readonly metamodels: MetamodelRegistry;
    @inject(InstanceModelStorage) private readonly instances: InstanceModelStorage;
    @inject(DiagramPositionStorage) private readonly positions: DiagramPositionStorage;
    @inject(EcoreParser) private readonly parser: EcoreParser;

    private readonly instanceHistories = new Map<string, History>();
    private readonly metamodelHistories = new Map<string, History>();

    getScope(): DocumentScope | undefined {
        const key = this.metamodels.getActiveMetamodelKey();
        const mode = this.state.get('viewMode');
        if (!key || this.state.get('modelType') !== 'ecore') return undefined;
        if (mode === 'instance') return { key, mode };
        // Ecore source files use the editor's XML history, including edits in Model view.
        if (mode === 'metamodel' && !this.state.get('ecoreSourceFiles')) return { key, mode };
        return undefined;
    }

    capture(scope: DocumentScope): string | undefined {
        if (scope.mode === 'instance') return this.instances.serializeActiveInstanceModel();
        const model = this.metamodels.getMetamodel(scope.key);
        if (!model) return undefined;
        return JSON.stringify({
            model: this.metamodels.serializeMetamodelToJSON(model),
            positions: [...this.positions.getAllPositions()],
            routes: [...this.positions.getAllRoutes()]
        });
    }

    record(scope: DocumentScope, before: string | undefined, after: string | undefined): void {
        if (before === undefined || after === undefined || before === after) return;
        const histories = this.histories(scope.mode);
        const history = histories.get(scope.key) ?? { edits: [], cursor: 0, savedCursor: 0 };
        if (history.savedCursor > history.cursor) history.savedCursor = -1;
        history.edits.splice(history.cursor, history.edits.length - history.cursor, { before, after });
        history.cursor++;
        if (history.edits.length > MAX_EDITS) {
            history.edits.shift();
            history.cursor--;
            history.savedCursor = Math.max(-1, history.savedCursor - 1);
        }
        histories.set(scope.key, history);
    }

    get current(): History | undefined {
        const scope = this.getScope();
        return scope && this.histories(scope.mode).get(scope.key);
    }

    async restore(direction: 'undo' | 'redo'): Promise<void> {
        const scope = this.getScope();
        if (!scope) return;
        const history = this.histories(scope.mode).get(scope.key);
        const edit = history?.edits[direction === 'undo' ? history.cursor - 1 : history.cursor];
        if (!history || !edit) return;
        const content = direction === 'undo' ? edit.before : edit.after;
        if (scope.mode === 'instance') {
            this.instances.installPreparedInstanceModel(this.instances.prepareInstanceModel(content));
        } else {
            const snapshot = JSON.parse(content);
            const model = await this.parser.parseEcoreJson(snapshot.model);
            this.metamodels.registerMetamodel(scope.key, model);
            this.state.set('ecoreModel', model);
            this.state.set('sourceContent', snapshot.model);
            this.positions.restorePositions(new Map(snapshot.positions));
            this.positions.restoreRoutes(new Map(snapshot.routes));
        }
        history.cursor += direction === 'undo' ? -1 : 1;
    }

    reset(scope: DocumentScope): void {
        this.histories(scope.mode).delete(scope.key);
    }

    private histories(mode: DocumentScope['mode']): Map<string, History> {
        return mode === 'instance' ? this.instanceHistories : this.metamodelHistories;
    }
}

// GLSP supplies the keyboard actions and model submission. These editors also change data
// outside the graphical model, so record the state used to regenerate and save each diagram.
@injectable()
export class EcoreCommandStack extends DefaultCommandStack {
    @inject(EcoreEditHistory) private readonly history: EcoreEditHistory;

    override async execute(command: Command): Promise<void> {
        if (this.history.getScope()) {
            await command.execute();
        } else {
            await super.execute(command);
        }
    }

    override canUndo(): boolean {
        return this.history.getScope() ? (this.history.current?.cursor ?? 0) > 0 : super.canUndo();
    }

    override canRedo(): boolean {
        const history = this.history.current;
        return this.history.getScope() ? !!history && history.cursor < history.edits.length : super.canRedo();
    }

    override undo(): Promise<void> {
        return this.history.getScope() ? this.history.restore('undo') : super.undo();
    }

    override redo(): Promise<void> {
        return this.history.getScope() ? this.history.restore('redo') : super.redo();
    }

    override get isDirty(): boolean {
        const history = this.history.current;
        return this.history.getScope() ? !!history && history.savedCursor !== history.cursor : super.isDirty;
    }

    override saveIsDone(): void {
        const history = this.history.current;
        if (history) history.savedCursor = history.cursor;
        else super.saveIsDone();
    }
}

@injectable()
export class EcoreHistoryDispatcher extends DefaultActionDispatcher {
    @inject(EcoreEditHistory) private readonly history: EcoreEditHistory;
    @inject(MetamodelRegistry) private readonly metamodels: MetamodelRegistry;
    @inject(InstanceModelStorage) private readonly instances: InstanceModelStorage;

    protected override async executeHandler(handler: ActionHandler, action: Action): Promise<Action[]> {
        if (DOCUMENT_LOADS.has(action.kind)) {
            const previousMetamodel = this.metamodels.getActiveMetamodel();
            const previousInstance = this.instances.getActiveInstanceModel();
            const responses = await super.executeHandler(handler, action);
            const key = this.metamodels.getActiveMetamodelKey();
            if (key && previousMetamodel !== this.metamodels.getActiveMetamodel()) {
                this.history.reset({ key, mode: 'metamodel' });
            }
            if (key && previousInstance !== this.instances.getActiveInstanceModel()) {
                this.history.reset({ key, mode: 'instance' });
            }
            return responses;
        }
        const scope = this.history.getScope();
        if (!scope || !this.isEdit(action, scope.mode)) return super.executeHandler(handler, action);
        const before = this.history.capture(scope);
        const responses = await super.executeHandler(handler, action);
        this.history.record(scope, before, this.history.capture(scope));
        const history = this.history.current;
        return responses.map(response => SetDirtyStateAction.is(response)
            ? { ...response, isDirty: !!history && history.savedCursor !== history.cursor }
            : response);
    }

    private isEdit(action: Action, mode: DocumentScope['mode']): boolean {
        if (Operation.is(action)) return true;
        if (mode === 'metamodel') return METAMODEL_EDITS.has(action.kind);
        return INSTANCE_EDITS.has(action.kind) || (action.kind === 'instanceConnection' && !!(action as InstanceConnectionRequest).choice);
    }
}
