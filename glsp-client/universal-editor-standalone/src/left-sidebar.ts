/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { GLSPActionDispatcher } from '@eclipse-glsp/client';
import { createSaveMetamodelAction, createSwitchModeAction, CreationContainerPath, SaveInstanceAction, LoadMetamodelResponse } from './ecore-client-actions';
import { RequestAction, ResponseAction } from '@eclipse-glsp/protocol';
import { CreateMetamodelDialog } from './ui/dialogs/create-metamodel-dialog';
import { chooseGraphicallyRepresentedClasses } from './ui/dialogs/graphically-represented-classes-dialog';
import { EcoreSourceEditor, EcoreSourceFile, EcoreSourceValidation } from './ecore-source-editor';
import { createStarterGraphicalShapes, GraphicalElement } from './graphical-model-editor';
import type { EcoreToolbar } from './ecore-toolbar';
import { parseGraphicalModel, readCreationContainerPaths, serializeGraphicalEcore, updateGraphicalClassSelection } from './graphical-model-format';
import { downloadEditorProjectZip, ProjectFile, readEditorProjectZip, readProjectMappings } from './editor-project-zip';
import type { ShapeMapping } from './ui/dialogs/shape-mapping-dialog';
import '../css/project-sidebar.css';

type GraphicalModelFile = { name: string; content: string };
type SelectedGraphicalModel = GraphicalModelFile & {
    classNames: string[];
    shapes: Map<string, GraphicalElement>;
    creationContainers: CreationContainerPath[];
};
type StoredMetamodel = { name: string; content: string; files?: EcoreSourceFile[]; graphicalModel?: GraphicalModelFile };
type MetamodelUploadResponse = LoadMetamodelResponse & { responseId: string };
interface MetamodelUploadRequest extends RequestAction<MetamodelUploadResponse> {
    filename: string;
    content: string;
    files?: StoredMetamodel['files'];
    project?: { mappings: ShapeMapping[]; graphicalClasses?: string[]; diagrams: ProjectFile[] };
}

interface EditorProjectResponse extends ResponseAction {
    metamodels?: ProjectFile[];
    mappings?: string;
    diagram?: string;
    diagrams?: string[];
    error?: string;
}

interface RequestEditorProject extends RequestAction<EditorProjectResponse> {
    includeEcoreSources: boolean;
    includeAllDiagrams: boolean;
}

type InstanceDiagram = { id: string; name: string };
type DiagramCommand = { command: 'list' } | { command: 'create'; name: string } |
    { command: 'open'; diagramId: string } | { command: 'load'; filename: string; content: string };
interface InstanceDiagramsResponse extends ResponseAction {
    kind: 'instanceDiagramsResponse';
    diagrams: InstanceDiagram[];
    activeId?: string;
    error?: string;
}

interface EcoreSourceValidationResponse extends ResponseAction, EcoreSourceValidation {
    kind: 'validateEcoreSourceResponse';
}

interface ValidateEcoreSourceRequest extends RequestAction<EcoreSourceValidationResponse> {
    kind: 'validateEcoreSource';
    files: EcoreSourceFile[];
}

export class LeftSidebar {
    private readonly sidebar: HTMLElement;
    private actionDispatcher: GLSPActionDispatcher | null = null;
    private readonly loadedContainer: HTMLDetailsElement;
    private readonly loadedList: HTMLDivElement;
    private readonly savedGraphicalModelsContainer: HTMLDetailsElement;
    private readonly savedGraphicalModelsList: HTMLDivElement;
    private readonly savedMappingModelsContainer: HTMLDetailsElement;
    private readonly savedMappingModelsList: HTMLDivElement;
    private readonly loadedInstancesContainer: HTMLDetailsElement;
    private readonly loadedInstancesList: HTMLDivElement;
    private readonly instanceDiagramsList = document.createElement('div');
    private readonly diagramStatus = document.createElement('p');
    private readonly metamodelViewButton: HTMLButtonElement;
    private readonly saveMetamodelButton: HTMLButtonElement;
    private readonly createGraphicalModelButton: HTMLButtonElement;
    private readonly editGraphicalModelButton: HTMLButtonElement;
    private readonly createInstanceButton: HTMLButtonElement;
    private readonly saveInstanceButton: HTMLButtonElement;
    private readonly loadInstanceButton: HTMLButtonElement;
    private readonly mapShapesBtn: HTMLButtonElement;
    private readonly editMappingButton: HTMLButtonElement;
    private readonly chooseClassesButton: HTMLButtonElement;
    private readonly modelHint = document.createElement('p');
    private readonly mappingHint = document.createElement('p');
    private readonly diagramHint = document.createElement('p');
    private readonly graphicalClassSection = document.createElement('section');
    private readonly graphicalClassStatus = document.createElement('div');
    private readonly importProjectButton = document.createElement('button');
    private readonly downloadProjectButton = document.createElement('button');
    private readonly projectStatus = document.createElement('div');
    private projectTransferPending = false;
    private projectConnectionReady = false;
    private currentMode: 'metamodel' | 'instance' = 'metamodel';
    private instanceSectionVisible = false;
    private instanceDiagrams: InstanceDiagram[] = [];
    private activeDiagramId?: string;
    private diagramRequestRevision = 0;
    private diagramCommandPending = false;
    private metamodelLoadedInSession: boolean = false; // Track if metamodel was actively loaded/created in this session
    private graphicalModelLoadedInSession: boolean = false; // Track if graphical model was actively loaded/created in this session
    private createMetamodelDialog: CreateMetamodelDialog;
    private readonly ecoreSourceEditor = new EcoreSourceEditor(
        () => { void this.applyEcoreSource(); },
        () => this.queueEcoreDraftSave(),
        files => this.validateEcoreSource(files)
    );
    private ecoreSourceName?: string;
    private ecoreGraphicalModel?: SelectedGraphicalModel;
    private ecoreDraftSaveTimer?: number;
    private metamodelUploadPending = false;
    private static readonly STORAGE_KEY = 'wf_loaded_metamodels';
    private static readonly GRAPHICAL_MODEL_STORAGE_KEY = 'wf_saved_graphical_models';
    private static readonly MAPPING_MODEL_STORAGE_KEY = 'wf_saved_mapping_models';
    private static readonly INSTANCE_STORAGE_KEY = 'wf_loaded_instances';
    private static readonly MAX_STORED = 10;

    constructor() {
        this.createMetamodelDialog = new CreateMetamodelDialog();
        this.sidebar = document.createElement('aside');
        this.sidebar.className = 'project-sidebar';
        this.sidebar.setAttribute('aria-label', 'Diagram project');

        const project = document.createElement('header');
        project.className = 'sidebar-project';
        const projectHeading = document.createElement('h2');
        projectHeading.textContent = 'Project files';
        this.importProjectButton.type = 'button';
        this.importProjectButton.className = 'sidebar-button';
        this.importProjectButton.textContent = 'Import ZIP';
        this.importProjectButton.addEventListener('click', () => this.selectProjectZip());
        this.downloadProjectButton.type = 'button';
        this.downloadProjectButton.className = 'sidebar-button';
        this.downloadProjectButton.textContent = 'Download ZIP';
        this.downloadProjectButton.addEventListener('click', () => {
            void this.transferProject('Preparing project ZIP…', () => this.downloadProject());
        });
        this.projectStatus.className = 'sidebar-note';
        this.projectStatus.setAttribute('role', 'status');
        this.projectStatus.hidden = true;
        project.append(projectHeading, this.createActionRow(this.importProjectButton, this.downloadProjectButton), this.projectStatus);
        this.sidebar.append(project);

        const metamodel = this.createStage(1, 'Metamodel', this.modelHint);
        const loadModel = this.createButton('Load model', () => this.selectMetamodelFiles(), true);
        loadModel.setAttribute('aria-describedby', this.modelHint.id);
        const createModel = this.createButton('Create model', () => this.createCustomMetamodel());
        this.saveMetamodelButton = this.createButton('Save model', () => this.saveActiveMetamodel());
        this.metamodelViewButton = this.createButton('Back to metamodel', () => this.switchToMetamodelMode(), true);
        [this.loadedContainer, this.loadedList] = this.createRecentList('Recent metamodels');
        metamodel.append(
            this.metamodelViewButton,
            this.createActionRow(loadModel, createModel),
            this.saveMetamodelButton,
            this.loadedContainer
        );

        const shapesHint = document.createElement('p');
        shapesHint.textContent = 'Define the shapes used in diagrams.';
        const shapes = this.createStage(2, 'Graphical model', shapesHint);
        this.graphicalClassSection.className = 'sidebar-class-selection';
        this.graphicalClassSection.setAttribute('aria-labelledby', 'graphical-class-section-title');
        const classHeading = document.createElement('h3');
        classHeading.id = 'graphical-class-section-title';
        classHeading.textContent = 'Graphically represented classes';
        const uploadSelection = this.createButton('Import selection', () => this.uploadGraphicalClassSelection());
        this.chooseClassesButton = this.createButton('Choose classes', () => this.createGraphicalClassSelection());
        this.graphicalClassStatus.className = 'sidebar-note';
        this.graphicalClassStatus.setAttribute('role', 'status');
        this.graphicalClassSection.append(classHeading, this.graphicalClassStatus, this.createActionRow(this.chooseClassesButton, uploadSelection));

        this.createGraphicalModelButton = this.createButton('Create graphical model', () => this.openGraphicalModelEditor('create'));
        this.editGraphicalModelButton = this.createButton('Edit graphical model', () => this.openGraphicalModelEditor('edit'), true);
        [this.savedGraphicalModelsContainer, this.savedGraphicalModelsList] = this.createRecentList('Recent graphical models');
        shapes.append(this.graphicalClassSection, this.editGraphicalModelButton, this.createGraphicalModelButton, this.savedGraphicalModelsContainer);

        const mappings = this.createStage(3, 'Shape mappings', this.mappingHint);
        this.editMappingButton = this.createButton('Edit mappings', async () => {
            await this.switchToMetamodelMode();
            this.openShapeMappingDialog('edit');
        }, true);
        this.mapShapesBtn = this.createButton('Create mappings', async () => {
            await this.switchToMetamodelMode();
            this.openShapeMappingDialog('create');
        });
        this.mapShapesBtn.setAttribute('aria-describedby', this.mappingHint.id);
        [this.savedMappingModelsContainer, this.savedMappingModelsList] = this.createRecentList('Recent mappings');
        mappings.append(this.editMappingButton, this.mapShapesBtn, this.savedMappingModelsContainer);

        const diagram = this.createStage(4, 'Instance diagram', this.diagramHint);
        this.createInstanceButton = this.createButton('Create diagram', () => this.createInstanceDiagram(), true);
        this.createInstanceButton.setAttribute('aria-describedby', this.diagramHint.id);
        this.saveInstanceButton = this.createButton('Save diagram', () => this.saveInstance(), true);
        this.loadInstanceButton = this.createButton('Load diagram', () => this.loadInstance());
        [this.loadedInstancesContainer, this.loadedInstancesList] = this.createRecentList('Recent diagrams');
        this.instanceDiagramsList.className = 'sidebar-diagram-list';
        this.instanceDiagramsList.setAttribute('role', 'group');
        this.instanceDiagramsList.setAttribute('aria-label', 'Open diagrams');
        this.diagramStatus.className = 'sidebar-note';
        this.diagramStatus.setAttribute('role', 'status');
        this.diagramStatus.hidden = true;
        diagram.append(this.createActionRow(this.saveInstanceButton, this.loadInstanceButton), this.createInstanceButton,
            this.instanceDiagramsList, this.diagramStatus, this.loadedInstancesContainer);

        this.renderLoadedMetamodels();
        this.renderSavedGraphicalModels();
        this.renderSavedMappingModels();
        this.renderLoadedInstances();
        this.updateMetamodelViewButtonVisibility('metamodel');
        this.updateCreateMappingModelButtonState();
        this.setVisualConfigurationAvailable(false);
    }

    private createStage(step: number, title: string, hint?: HTMLParagraphElement): HTMLElement {
        const section = document.createElement('section');
        section.className = 'sidebar-stage';
        section.dataset.step = String(step);
        const heading = document.createElement('h2');
        heading.id = `sidebar-step-${step}`;
        heading.textContent = `${step}. ${title}`;
        section.setAttribute('aria-labelledby', heading.id);
        section.append(heading);
        if (hint) {
            hint.id = `${heading.id}-hint`;
            hint.className = 'sidebar-note';
            section.append(hint);
        }
        this.sidebar.append(section);
        return section;
    }

    private createButton(label: string, action: () => void | Promise<void>, primary = false): HTMLButtonElement {
        const button = document.createElement('button');
        button.type = 'button';
        button.className = primary ? 'sidebar-button sidebar-button--primary' : 'sidebar-button';
        button.textContent = label;
        button.addEventListener('click', () => { void action(); });
        return button;
    }

    private createActionRow(...buttons: HTMLButtonElement[]): HTMLDivElement {
        const row = document.createElement('div');
        row.className = 'sidebar-actions';
        row.append(...buttons);
        return row;
    }

    private createRecentList(label: string): [HTMLDetailsElement, HTMLDivElement] {
        const details = document.createElement('details');
        details.className = 'sidebar-recent';
        const summary = document.createElement('summary');
        summary.textContent = label;
        const list = document.createElement('div');
        list.className = 'sidebar-file-list';
        details.append(summary, list);
        return [details, list];
    }

    public attach(): void {
        document.body.appendChild(this.sidebar);
        document.body.style.setProperty('--left-sidebar-width', 'clamp(214px, 25vw, 260px)');
        document.body.style.paddingLeft = 'var(--left-sidebar-width)';
        this.ecoreSourceEditor.attach();
        window.addEventListener('pagehide', () => this.savePendingEcoreDraft());
    }

    public setActionDispatcher(dispatcher: GLSPActionDispatcher): void {
        this.actionDispatcher = dispatcher;
        this.diagramRequestRevision++;
        this.instanceDiagrams = [];
        this.activeDiagramId = undefined;
        this.updateDiagramAvailability();
        this.projectConnectionReady = false;
        this.updateProjectButtons();
    }

    public enableProjectTransfer(): void {
        this.projectConnectionReady = true;
        this.updateProjectButtons();
    }

    public get isEcoreWorkspace(): boolean {
        return this.ecoreSourceName !== undefined;
    }

    public setVisualConfigurationAvailable(available: boolean): void {
        this.instanceSectionVisible = available;
        if (!available) {
            this.diagramRequestRevision++;
            this.instanceDiagrams = [];
            this.activeDiagramId = undefined;
        }
        this.updateDiagramAvailability();
    }

    public setMode(mode: 'metamodel' | 'instance'): void {
        this.currentMode = mode;
        this.ecoreSourceEditor.setVisible(mode === 'metamodel' && this.ecoreSourceName !== undefined);
        this.updateMetamodelViewButtonVisibility(mode);
        this.updateDiagramAvailability();
    }

    private async createCustomMetamodel(): Promise<void> {
        if (!this.actionDispatcher) {
            console.error('Action dispatcher not available');
            return;
        }

        try {
            const options = await this.createMetamodelDialog.show();
            if (this.metamodelUploadPending) {
                alert('Wait for the current metamodel upload to finish.');
                return;
            }
            this.closeEcoreSource();
            await this.switchToMetamodelMode();

            const action = {
                kind: 'createCustomMetamodel',
                packageName: options.packageName,
                nsURI: options.nsURI,
                nsPrefix: options.nsPrefix
            };
            this.actionDispatcher.dispatch(action);
            this.metamodelLoadedInSession = true;
            setTimeout(() => this.updateSaveMetamodelButtonVisibility(), 500);
            this.updateCreateMappingModelButtonState();
        } catch (error) {
            if (error instanceof Error && error.message !== 'User cancelled') {
                console.error('Error creating custom metamodel:', error);
                alert(`Error creating custom metamodel: ${error instanceof Error ? error.message : String(error)}`);
            }
        }
    }

    private async saveActiveMetamodel(): Promise<void> {
        if (!this.actionDispatcher) {
            console.warn('Action dispatcher not available');
            return;
        }

        try {
            const defaultFilename = 'metamodel.json';
            const input = prompt('Enter filename for saving the metamodel:', defaultFilename);
            if (input === null) {
                return;
            }
            const trimmed = input.trim();
            const filename = trimmed.length > 0 ? trimmed : defaultFilename;

            await this.actionDispatcher.dispatch(createSaveMetamodelAction(filename));

            alert(`Metamodel save requested for ${filename}.`);
        } catch (error) {
            console.error('Error saving metamodel:', error);
            alert('Error saving metamodel: ' + error);
        }
    }

    private selectMetamodelFiles(): void {
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.json,.ecore';
        fileInput.multiple = true;
        fileInput.style.display = 'none';

        fileInput.addEventListener('change', async () => {
            const files = Array.from(fileInput.files ?? []);
            if (files.length === 0) return;
            try {
                if (files.length === 1) {
                    await this.loadMetamodel({ name: files[0].name, content: await files[0].text() });
                } else {
                    if (files.some(file => !/\.ecore$/i.test(file.name))) {
                        throw new Error('Select either one JSON file or a set of .ecore files.');
                    }
                    const parts = await Promise.all(files.map(async file => ({ filename: file.name, content: await file.text() })));
                    const name = parts.map(file => file.filename).sort().join(', ');
                    await this.loadMetamodel({ name, content: '', files: parts });
                }
            } catch (e) {
                console.error('Error loading metamodel:', e);
                alert(`Error loading metamodel: ${e instanceof Error ? e.message : String(e)}`);
            }
        });

        document.body.appendChild(fileInput);
        fileInput.click();
        document.body.removeChild(fileInput);
    }

    private async loadMetamodel(entry: StoredMetamodel): Promise<void> {
        if (this.metamodelUploadPending) {
            throw new Error('Wait for the current metamodel upload to finish.');
        }
        if (entry.files?.length || /\.ecore$/i.test(entry.name)) {
            const files = entry.files?.length ? entry.files : [{ filename: entry.name, content: entry.content }];
            this.savePendingEcoreDraft();
            this.ecoreSourceName = entry.name;
            this.ecoreGraphicalModel = undefined;
            const graphicalModel = entry.graphicalModel ?? this.getStoredMetamodels()
                .find(model => model.name === entry.name)?.graphicalModel;
            if (graphicalModel) {
                try {
                    this.ecoreGraphicalModel = this.readEcoreGraphicalModel(graphicalModel);
                } catch (error) {
                    console.warn('Could not restore the selected graphical model:', error);
                }
            }
            this.ecoreSourceEditor.loadFiles(files);
            this.ecoreSourceEditor.setVisible(true);
            this.setMode('metamodel');
            this.metamodelLoadedInSession = false;
            this.setVisualConfigurationAvailable(false);
            this.updateCreateMappingModelButtonState();
            await this.applyEcoreSource();
            return;
        }

        this.metamodelUploadPending = true;
        try {
            const response = await this.submitMetamodel(entry);
            this.closeEcoreSource();
            await this.switchToMetamodelMode();
            this.addLoadedMetamodel(entry);
            this.updateMetamodelControls();
            if (response.warnings?.length) {
                alert(response.warnings.join('\n'));
            }
        } finally {
            this.metamodelUploadPending = false;
        }
    }

    private async submitMetamodel(entry: StoredMetamodel, project?: MetamodelUploadRequest['project']): Promise<MetamodelUploadResponse> {
        const dispatcher = this.actionDispatcher;
        if (!dispatcher) {
            throw new Error('Connect to the editor server to apply this metamodel.');
        }

        const request: MetamodelUploadRequest = {
            kind: 'loadMetamodel',
            requestId: RequestAction.generateRequestId(),
            filename: entry.name,
            content: entry.content,
            files: entry.files,
            project
        };
        const response = await dispatcher.requestUntil(request, 30000);
        if (!response) {
            throw new Error('The server did not respond to the metamodel upload.');
        }
        if (response.kind !== 'loadMetamodelResponse') {
            throw new Error('The server returned an unexpected reply to the metamodel upload.');
        }
        if (!response.success) {
            throw new Error(response.message ?? 'The server rejected the metamodel upload.');
        }
        await dispatcher.dispatch({ ...response, responseId: '' } as MetamodelUploadResponse);
        return response;
    }

    private updateMetamodelControls(): void {
        this.metamodelLoadedInSession = true;
        this.updateSaveMetamodelButtonVisibility();
        this.updateCreateMappingModelButtonState();
    }

    private selectProjectZip(): void {
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.zip,application/zip';
        input.addEventListener('change', () => {
            const file = input.files?.[0];
            if (file) void this.transferProject('Importing project ZIP…', () => this.importProject(file));
        });
        input.click();
    }

    private async transferProject(message: string, transfer: () => Promise<string>): Promise<void> {
        if (this.projectTransferPending) return;
        this.projectTransferPending = true;
        this.updateProjectButtons();
        this.updateDiagramAvailability();
        this.projectStatus.hidden = false;
        this.projectStatus.style.color = '#444';
        this.projectStatus.textContent = message;
        try {
            this.projectStatus.textContent = await transfer();
        } catch (error) {
            this.projectStatus.style.color = '#94281f';
            this.projectStatus.textContent = error instanceof Error ? error.message : String(error);
        } finally {
            this.projectTransferPending = false;
            this.updateProjectButtons();
            this.updateDiagramAvailability();
        }
    }

    private updateProjectButtons(): void {
        const available = this.projectConnectionReady && !this.projectTransferPending;
        this.importProjectButton.disabled = !available;
        this.downloadProjectButton.disabled = !available || !this.metamodelLoadedInSession;
    }

    private async importProject(file: File): Promise<string> {
        const archive = await readEditorProjectZip(file);
        if (this.metamodelUploadPending) throw new Error('Wait for the current metamodel upload to finish.');
        const editor = window.globalGraphicalModelEditor;
        const mappingDialog = window.globalShapeMappingDialog;
        if (!editor || !mappingDialog) throw new Error('Connect to the editor server before importing a project.');
        const isEcore = archive.metamodels.every(entry => /\.ecore$/i.test(entry.filename));
        const first = archive.metamodels[0];
        const basename = (filename: string): string => filename.split('/').at(-1)!;
        const entry: StoredMetamodel = isEcore
            ? { name: archive.metamodels.map(item => item.filename).sort().join(', '), content: '', files: archive.metamodels }
            : { name: basename(first.filename), content: first.content };
        const graphicalFile = archive.graphicalModel && {
            name: basename(archive.graphicalModel.filename), content: archive.graphicalModel.content
        };
        const profile = isEcore && graphicalFile ? this.readEcoreGraphicalModel(graphicalFile) : undefined;
        let shapes = profile?.shapes ?? new Map<string, GraphicalElement>();
        if (graphicalFile && !profile) {
            const model = parseGraphicalModel(graphicalFile.content);
            const entries = model.shapes ?? model.elements;
            if (!Array.isArray(entries)) throw new Error('The graphical model in the ZIP must contain a shapes list.');
            shapes = editor.readGraphicalModelShapes(entries);
            if (shapes.size !== entries.length) throw new Error('Each graphical shape in the ZIP needs a unique ID.');
        }
        const mappings = readProjectMappings(archive.mappings);
        if (graphicalFile && mappings.some(mapping => !shapes.has(mapping.shapeId))) {
            throw new Error('A mapping points to a shape that is missing from the graphical model in the ZIP.');
        }
        this.metamodelUploadPending = true;
        let response: MetamodelUploadResponse;
        try {
            response = await this.submitMetamodel(entry, {
                mappings, graphicalClasses: profile?.classNames, diagrams: archive.diagrams
            });
        } finally {
            this.metamodelUploadPending = false;
        }
        this.closeEcoreSource();
        if (entry.files) {
            this.ecoreSourceName = entry.name;
            this.ecoreGraphicalModel = profile;
            this.ecoreSourceEditor.loadFiles(entry.files);
            this.ecoreSourceEditor.setStatus(['Ecore files applied.', ...(response.warnings ?? [])].join('\n'));
            entry.graphicalModel = graphicalFile;
        } else {
            editor.loadFromContent(graphicalFile?.content ?? '{"shapes":[]}');
        }
        this.graphicalModelLoadedInSession = !!graphicalFile;
        this.addLoadedMetamodel(entry);
        this.updateMetamodelControls();
        mappingDialog.adoptProjectMappings(mappings, shapes, this.getConcreteMappingClasses());
        this.updateEditMappingButtonVisibility();
        if (archive.diagrams.length) {
            await this.switchToInstanceMode();
            this.setMode('instance');
        } else {
            await this.switchToMetamodelMode();
            this.setMode('metamodel');
        }
        await this.refreshDiagrams();
        return `Imported ${file.name}${archive.diagrams.length ? ' and opened its diagram' : ''}.`;
    }

    private async downloadProject(): Promise<string> {
        if (!this.actionDispatcher) throw new Error('Connect to the editor server before downloading a project.');
        if (this.metamodelUploadPending) throw new Error('Wait for the current metamodel upload to finish.');
        const selected = this.ecoreGraphicalModel;
        const graphicalContent = this.isEcoreWorkspace ? selected?.content : window.globalGraphicalModelEditor?.exportGraphicalModel();
        const request: RequestEditorProject = {
            kind: 'requestEditorProject', requestId: RequestAction.generateRequestId(),
            includeEcoreSources: this.isEcoreWorkspace, includeAllDiagrams: true
        };
        const response = await this.actionDispatcher.requestUntil(request, 30000);
        if (!response || response.kind !== 'editorProjectResponse') throw new Error('The server did not return a project snapshot.');
        if (!response.metamodels?.length) throw new Error(response.error ?? 'The current metamodel could not be exported.');
        downloadEditorProjectZip({
            metamodels: response.metamodels,
            graphicalModel: graphicalContent ? { filename: selected?.name ?? 'graphical-model.json', content: graphicalContent } : undefined,
            mappings: response.mappings ? { filename: 'mappings.json', content: response.mappings } : undefined,
            diagrams: (response.diagrams ?? (response.diagram ? [response.diagram] : [])).map((content, index) => ({
                filename: index === 0 ? 'diagram.json' : `diagram-${index + 1}.json`,
                content
            }))
        });
        return 'Downloaded diagram-project.zip.';
    }

    private async validateEcoreSource(files: EcoreSourceFile[]): Promise<EcoreSourceValidation> {
        if (!this.actionDispatcher) throw new Error('Connect to the editor server to validate Ecore files.');
        const request: ValidateEcoreSourceRequest = {
            kind: 'validateEcoreSource',
            requestId: RequestAction.generateRequestId(),
            files
        };
        const result = await this.actionDispatcher.requestUntil(request, 15000);
        if (result?.kind !== 'validateEcoreSourceResponse') {
            throw new Error('The server did not return an Ecore validation result.');
        }
        return result;
    }

    private async applyEcoreSource(): Promise<void> {
        if (!this.ecoreSourceName || this.metamodelUploadPending) {
            return;
        }
        this.metamodelUploadPending = true;
        const entry = this.createEcoreDraft(this.ecoreSourceName);
        this.cancelEcoreDraftSave();
        this.addLoadedMetamodel(entry);
        this.ecoreSourceEditor.setApplying(true);
        this.ecoreSourceEditor.setStatus('Applying Ecore files…');
        try {
            const response = await this.submitMetamodel(entry);
            await this.switchToMetamodelMode();
            this.updateMetamodelControls();
            this.ecoreSourceEditor.setStatus(['Ecore files applied.', ...(response.warnings ?? [])].join('\n'));
        } catch (error) {
            const message = error instanceof Error ? error.message : String(error);
            this.ecoreSourceEditor.setStatus(`Could not apply Ecore files. ${message}`, true);
        } finally {
            this.ecoreSourceEditor.setApplying(false);
            this.metamodelUploadPending = false;
        }
    }

    private queueEcoreDraftSave(): void {
        this.ecoreSourceEditor.setStatus('Source edited. Apply the Ecore files to update the active metamodel.');
        this.cancelEcoreDraftSave();
        this.ecoreDraftSaveTimer = window.setTimeout(() => this.savePendingEcoreDraft(), 300);
    }

    private cancelEcoreDraftSave(): void {
        if (this.ecoreDraftSaveTimer !== undefined) {
            window.clearTimeout(this.ecoreDraftSaveTimer);
            this.ecoreDraftSaveTimer = undefined;
        }
    }

    private savePendingEcoreDraft(): void {
        if (this.ecoreDraftSaveTimer !== undefined && this.ecoreSourceName) {
            this.cancelEcoreDraftSave();
            this.addLoadedMetamodel(this.createEcoreDraft(this.ecoreSourceName));
        }
    }

    private createEcoreDraft(name: string): StoredMetamodel {
        const model = this.ecoreGraphicalModel;
        const graphicalModel = model ? { name: model.name, content: model.content } : undefined;
        return { name, content: '', files: this.ecoreSourceEditor.getFiles(), graphicalModel };
    }

    private closeEcoreSource(): void {
        this.savePendingEcoreDraft();
        this.ecoreSourceName = undefined;
        this.ecoreGraphicalModel = undefined;
        window.globalShapeMappingDialog?.setGraphicalModelScope();
        this.ecoreSourceEditor.setVisible(false);
        this.updateMetamodelViewButtonVisibility(this.currentMode);
    }

    private addLoadedMetamodel(entry: StoredMetamodel): void {
        const current = this.getStoredMetamodels();
        const without = current.filter(e => e.name !== entry.name);
        const next = [entry, ...without].slice(0, LeftSidebar.MAX_STORED);
        try {
            localStorage.setItem(LeftSidebar.STORAGE_KEY, JSON.stringify(next));
        } catch (e) {
        }
        this.renderLoadedMetamodels();
    }

    private getStoredMetamodels(): StoredMetamodel[] {
        try {
            const raw = localStorage.getItem(LeftSidebar.STORAGE_KEY);
            if (!raw) return [];
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return [];
            return arr
                .filter(x => x && typeof x.name === 'string' && typeof x.content === 'string')
                .map(x => ({ name: x.name, content: x.content, files: x.files, graphicalModel: x.graphicalModel }));
        } catch {
            return [];
        }
    }

    private renderLoadedMetamodels(): void {
        this.updateSaveMetamodelButtonVisibility();
        this.renderRecentFiles(this.loadedContainer, this.loadedList, this.getStoredMetamodels(),
            name => this.reloadFromStorageName(name), name => this.deleteStoredMetamodel(name));
    }

    private async reloadFromStorageName(name: string): Promise<void> {
        this.savePendingEcoreDraft();
        const items = this.getStoredMetamodels();
        const match = items.find(e => e.name === name);
        if (!match) return;
        try {
            await this.loadMetamodel(match);
        } catch (e) {
            console.error('Error reloading metamodel:', e);
            alert(`Error reloading metamodel: ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    private deleteStoredMetamodel(name: string): void {
        const confirmDelete = confirm(`Remove stored metamodel '${name}' from the list?`);
        if (!confirmDelete) {
            return;
        }
        const next = this.getStoredMetamodels().filter(entry => entry.name !== name);
        try {
            localStorage.setItem(LeftSidebar.STORAGE_KEY, JSON.stringify(next));
        } catch {
        }
        this.renderLoadedMetamodels();
        this.updateSaveMetamodelButtonVisibility();
    }

    private readEcoreGraphicalModel(file: GraphicalModelFile): SelectedGraphicalModel {
        const data = parseGraphicalModel(file.content);
        const names: unknown = data?.mappableClasses;
        if (!Array.isArray(names) || names.some(name => typeof name !== 'string' || name.trim() === '')) {
            throw new Error('The graphical model must contain a mappableClasses list of metamodel class names.');
        }
        if (!Array.isArray(data.shapes) || data.shapes.length === 0) {
            throw new Error('The graphical model must contain a non-empty shapes list.');
        }
        if (data.shapes.some((shape: unknown) =>
            !shape || typeof shape !== 'object' || !('id' in shape) || typeof shape.id !== 'string' || !shape.id.trim())) {
            throw new Error('Every shape in the graphical model must have an ID.');
        }
        const editor = window.globalGraphicalModelEditor;
        if (!editor) {
            throw new Error('The graphical model editor is not ready.');
        }
        const shapes = editor.readGraphicalModelShapes(data.shapes);
        if (shapes.size !== data.shapes.length) {
            throw new Error('Every shape in the graphical model must have a unique ID.');
        }
        return {
            ...file,
            classNames: [...new Set<string>(names.map(name => name.trim()))],
            shapes,
            creationContainers: readCreationContainerPaths(data.creationContainers)
        };
    }

    private uploadGraphicalClassSelection(): void {
        const workspace = this.ecoreSourceName;
        if (!workspace || !this.metamodelLoadedInSession || this.metamodelUploadPending) {
            return;
        }
        const input = document.createElement('input');
        input.type = 'file';
        input.accept = '.ecore,.json,application/xml,application/json';
        input.addEventListener('change', async () => {
            const file = input.files?.[0];
            if (!file) return;
            try {
                const content = await file.text();
                if (this.ecoreSourceName !== workspace || this.metamodelUploadPending) return;
                await this.activateGraphicalClassSelection(workspace, { name: file.name, content });
            } catch (error) {
                alert(`Could not upload class selection. ${error instanceof Error ? error.message : String(error)}`);
            }
        });
        input.click();
    }

    private async createGraphicalClassSelection(): Promise<void> {
        const workspace = this.ecoreSourceName;
        if (!workspace || !this.metamodelLoadedInSession || this.metamodelUploadPending) return;
        const current = this.ecoreGraphicalModel;
        const classes = this.getConcreteMappingClasses().sort((left, right) => left.localeCompare(right));
        const selected = await chooseGraphicallyRepresentedClasses(classes, current?.classNames ?? []);
        if (!selected || this.ecoreSourceName !== workspace || this.metamodelUploadPending || this.ecoreGraphicalModel !== current) return;
        try {
            const name = current?.name ?? 'graphically-represented-classes.ecore';
            const content = current
                ? updateGraphicalClassSelection(current.content, selected)
                : serializeGraphicalEcore(createStarterGraphicalShapes(), selected, name);
            await this.activateGraphicalClassSelection(workspace, { name, content });
        } catch (error) {
            alert(`Could not save class selection. ${error instanceof Error ? error.message : String(error)}`);
        }
    }

    private async activateGraphicalClassSelection(workspace: string, file: GraphicalModelFile): Promise<void> {
        const model = this.readEcoreGraphicalModel(file);
        const concrete = new Set(this.getConcreteMappingClasses());
        const unavailable = model.classNames.filter(name => !concrete.has(name));
        if (unavailable.length) {
            throw new Error(`These classes are missing or cannot be instantiated: ${unavailable.join(', ')}.`);
        }
        this.ecoreGraphicalModel = model;
        this.cancelEcoreDraftSave();
        this.addLoadedMetamodel(this.createEcoreDraft(workspace));
        this.updateCreateMappingModelButtonState();
        await window.globalShapeMappingDialog?.applyGraphicalClassSelection();
        this.updateEditMappingButtonVisibility();
    }


    public addSavedGraphicalModel(filename: string, content: string): void {
        const current = this.getSavedGraphicalModels();
        const without = current.filter(e => e.name !== filename);
        const next = [{ name: filename, content }, ...without].slice(0, LeftSidebar.MAX_STORED);
        try {
            localStorage.setItem(LeftSidebar.GRAPHICAL_MODEL_STORAGE_KEY, JSON.stringify(next));
        } catch (e) {
        }
        this.renderSavedGraphicalModels();
        this.graphicalModelLoadedInSession = true;
        this.updateEditGraphicalModelButtonVisibility();
        this.updateCreateMappingModelButtonState();
    }

    private getSavedGraphicalModels(): Array<{ name: string; content: string }> {
        try {
            const raw = localStorage.getItem(LeftSidebar.GRAPHICAL_MODEL_STORAGE_KEY);
            if (!raw) return [];
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return [];
            return arr
                .filter(x => x && typeof x.name === 'string' && typeof x.content === 'string')
                .map(x => ({ name: x.name as string, content: x.content as string }));
        } catch {
            return [];
        }
    }

    private renderSavedGraphicalModels(): void {
        this.renderRecentFiles(this.savedGraphicalModelsContainer, this.savedGraphicalModelsList, this.getSavedGraphicalModels(),
            name => this.reloadSavedGraphicalModel(name), name => this.deleteSavedGraphicalModel(name));
    }

    private async reloadSavedGraphicalModel(name: string): Promise<void> {
        const items = this.getSavedGraphicalModels();
        const match = items.find(e => e.name === name);
        if (!match) return;

        const editor = (window as any).globalGraphicalModelEditor;
        if (editor && editor.loadFromContent) {
            try {
                if (editor.show) {
                    editor.show();
                }
                setTimeout(() => {
                    editor.loadFromContent(match.content);
                    this.graphicalModelLoadedInSession = true;
                    this.updateEditGraphicalModelButtonVisibility();
                    this.updateCreateMappingModelButtonState();
                }, 100);
            } catch (e) {
                console.error('Error reloading graphical model:', e);
                alert('Error reloading graphical model: ' + e);
            }
        } else {
            alert('Graphical Model Editor not available.');
        }
    }

    private deleteSavedGraphicalModel(name: string): void {
        const confirmDelete = confirm(`Remove saved graphical model '${name}' from the list?`);
        if (!confirmDelete) {
            return;
        }
        const next = this.getSavedGraphicalModels().filter(entry => entry.name !== name);
        try {
            localStorage.setItem(LeftSidebar.GRAPHICAL_MODEL_STORAGE_KEY, JSON.stringify(next));
        } catch {
        }
        this.renderSavedGraphicalModels();
    }

    public addSavedMappingModel(filename: string, content: string): void {
        const current = this.getSavedMappingModels();
        const without = current.filter(e => e.name !== filename);
        const next = [{ name: filename, content }, ...without].slice(0, LeftSidebar.MAX_STORED);
        try {
            localStorage.setItem(LeftSidebar.MAPPING_MODEL_STORAGE_KEY, JSON.stringify(next));
        } catch (e) {
        }
        this.renderSavedMappingModels();
    }

    private getSavedMappingModels(): Array<{ name: string; content: string }> {
        try {
            const raw = localStorage.getItem(LeftSidebar.MAPPING_MODEL_STORAGE_KEY);
            if (!raw) return [];
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return [];
            return arr
                .filter(x => x && typeof x.name === 'string' && typeof x.content === 'string')
                .map(x => ({ name: x.name as string, content: x.content as string }));
        } catch {
            return [];
        }
    }

    private renderSavedMappingModels(): void {
        const available = this.metamodelLoadedInSession && (!this.isEcoreWorkspace || this.getScopedMappingClasses().length > 0);
        this.renderRecentFiles(this.savedMappingModelsContainer, this.savedMappingModelsList, this.getSavedMappingModels(),
            name => this.reloadSavedMappingModel(name), name => this.deleteSavedMappingModel(name), available);
    }

    private async reloadSavedMappingModel(name: string): Promise<void> {
        const items = this.getSavedMappingModels();
        const match = items.find(e => e.name === name);
        if (!match) return;

        const mappingDialog = (window as any).globalShapeMappingDialog;
        if (mappingDialog && mappingDialog.loadFromContent) {
            try {
                const inputs = this.getMappingInputs(true);
                if (inputs) {
                    mappingDialog.loadFromContent(match.content, true, inputs.classNames, inputs.shapes);
                    this.updateEditMappingButtonVisibility();
                }
            } catch (e) {
                console.error('Error reloading mapping model:', e);
                alert('Error reloading mapping model: ' + e);
            }
        } else {
            alert('Shape Mapping Dialog not available.');
        }
    }

    private deleteSavedMappingModel(name: string): void {
        const confirmDelete = confirm(`Remove saved mapping model '${name}' from the list?`);
        if (!confirmDelete) {
            return;
        }
        const next = this.getSavedMappingModels().filter(entry => entry.name !== name);
        try {
            localStorage.setItem(LeftSidebar.MAPPING_MODEL_STORAGE_KEY, JSON.stringify(next));
        } catch {
        }
        this.renderSavedMappingModels();
    }


    private updateDiagramAvailability(): void {
        const available = this.instanceSectionVisible;
        const busy = this.diagramCommandPending || this.projectTransferPending;
        this.createInstanceButton.disabled = !available || busy;
        this.loadInstanceButton.disabled = !available || busy;
        this.diagramHint.textContent = available ? '' : 'Load or apply a metamodel with classes to open a diagram.';
        this.diagramHint.hidden = available;
        this.loadedInstancesContainer.hidden = !available || this.loadedInstancesList.childElementCount === 0;
        this.saveInstanceButton.hidden = !available || this.currentMode !== 'instance' || !this.activeDiagramId;
        this.saveInstanceButton.disabled = busy;
        this.renderInstanceDiagrams();
        this.updateWorkflowHighlight();
    }

    private renderInstanceDiagrams(): void {
        this.instanceDiagramsList.hidden = !this.instanceSectionVisible || !this.instanceDiagrams.length;
        this.instanceDiagramsList.replaceChildren(...this.instanceDiagrams.map(({ id, name }) => {
            const button = this.createButton(name, () => {
                if (id !== this.activeDiagramId || this.currentMode !== 'instance') {
                    void this.runDiagramCommand({ command: 'open', diagramId: id });
                }
            });
            button.title = name;
            button.disabled = this.diagramCommandPending || this.projectTransferPending;
            if (id === this.activeDiagramId) button.setAttribute('aria-current', 'true');
            return button;
        }));
    }

    public async refreshDiagrams(): Promise<void> {
        if (!this.instanceSectionVisible || this.diagramCommandPending) return;
        try {
            await this.requestDiagrams({ command: 'list' });
        } catch (error) {
            console.warn('Could not refresh instance diagrams:', error);
        }
    }

    private async requestDiagrams(command: DiagramCommand): Promise<void> {
        if (!this.actionDispatcher) throw new Error('Connect to the editor server first.');
        const revision = ++this.diagramRequestRevision;
        const request: RequestAction<InstanceDiagramsResponse> & DiagramCommand = {
            kind: 'instanceDiagrams', requestId: RequestAction.generateRequestId(), ...command
        };
        const response = await this.actionDispatcher.requestUntil(request, 30000);
        if (response?.kind !== 'instanceDiagramsResponse') throw new Error('The server did not return the diagram list.');
        if (response.error) throw new Error(response.error);
        if (revision !== this.diagramRequestRevision) return;
        this.instanceDiagrams = response.diagrams;
        this.activeDiagramId = response.activeId;
        this.updateDiagramAvailability();
    }

    private async runDiagramCommand(command: Exclude<DiagramCommand, { command: 'list' }>): Promise<boolean> {
        if (this.diagramCommandPending || this.metamodelUploadPending || this.projectTransferPending) return false;
        this.diagramCommandPending = true;
        this.diagramStatus.hidden = true;
        this.updateDiagramAvailability();
        try {
            await this.requestDiagrams(command);
            return true;
        } catch (error) {
            this.diagramStatus.textContent = error instanceof Error ? error.message : String(error);
            this.diagramStatus.hidden = false;
            return false;
        } finally {
            this.diagramCommandPending = false;
            this.updateDiagramAvailability();
        }
    }

    private async createInstanceDiagram(): Promise<void> {
        const name = prompt('Diagram name', `Diagram ${this.instanceDiagrams.length + 1}`)?.trim();
        if (name) await this.runDiagramCommand({ command: 'create', name });
    }


    private async switchToInstanceMode(): Promise<void> {
        if (this.metamodelUploadPending) {
            return;
        }
        const toolbar: any = (window as any).globalToolbar;
        if (toolbar && typeof toolbar.switchToMode === 'function') {
            try {
                await toolbar.switchToMode('instance');
                return;
            } catch (error) {
                console.error('Error switching mode via toolbar:', error);
            }
        }

        if (!this.actionDispatcher) {
            console.warn('Action dispatcher not available');
            return;
        }
        try {
            await this.actionDispatcher.dispatch(createSwitchModeAction('instance'));
        } catch (error) {
            console.error('Error switching to instance mode:', error);
            alert('Error switching to instance mode: ' + error);
        }
    }

    private async switchToMetamodelMode(): Promise<void> {
        if (this.ecoreSourceName) {
            this.ecoreSourceEditor.setVisible(true);
        }
        const toolbar: any = (window as any).globalToolbar;
        if (toolbar && typeof toolbar.switchToMode === 'function') {
            try {
                await toolbar.switchToMode('metamodel');
                return;
            } catch (error) {
                console.error('Error switching mode via toolbar:', error);
            }
        }

        if (!this.actionDispatcher) {
            console.warn('Action dispatcher not available');
            return;
        }
        try {
            await this.actionDispatcher.dispatch(createSwitchModeAction('metamodel'));
        } catch (error) {
            console.error('Error switching to metamodel mode:', error);
            alert('Error switching to metamodel mode: ' + error);
        }
    }

    private updateMetamodelViewButtonVisibility(mode: 'metamodel' | 'instance'): void {
        this.metamodelViewButton.textContent = this.ecoreSourceName ? 'Back to Ecore source' : 'Back to metamodel';
        this.metamodelViewButton.hidden = mode !== 'instance';
    }

    private renderRecentFiles(
        container: HTMLDetailsElement,
        list: HTMLDivElement,
        files: Array<{ name: string }>,
        onOpen: (name: string) => void | Promise<void>,
        onRemove: (name: string) => void,
        available = true
    ): void {
        container.hidden = !available || files.length === 0;
        list.replaceChildren(...files.map(({ name }) => {
            const row = document.createElement('div');
            row.className = 'sidebar-file';
            const open = this.createButton(name, () => onOpen(name));
            open.title = `Reopen ${name}`;
            open.setAttribute('aria-label', open.title);
            const remove = this.createButton('Remove', () => onRemove(name));
            remove.setAttribute('aria-label', `Remove ${name} from recent files`);
            row.append(open, remove);
            return row;
        }));
    }

    private updateWorkflowHighlight(): void {
        const step = this.currentMode === 'instance' ? 4
            : !this.metamodelLoadedInSession ? 1
                : this.mapShapesBtn.disabled && this.editMappingButton.hidden ? 2
                    : this.editMappingButton.hidden ? 3 : 4;
        this.sidebar.querySelector('[aria-current="step"]')?.removeAttribute('aria-current');
        this.sidebar.querySelector(`[data-step="${step}"]`)?.setAttribute('aria-current', 'step');
    }

    private looksLikeRootClass(name: string): boolean {
        if (!name) {
            return false;
        }
        const normalized = name.toLowerCase();
        // Only filter out classes that explicitly have "root" in their name
        // This prevents newly created classes from being incorrectly filtered out
        return normalized === 'root' || normalized === 'rootelement' || normalized === 'rootnode';
    }

    private openGraphicalModelEditor(mode: 'create' | 'edit' = 'edit'): void {
        const editor = (window as any).globalGraphicalModelEditor;
        if (editor) {
            editor.show(mode, mode === 'edit' ? this.ecoreGraphicalModel : undefined);
            if (mode === 'edit') {
                this.graphicalModelLoadedInSession = true;
                this.updateEditGraphicalModelButtonVisibility();
                this.updateCreateMappingModelButtonState();
            }
        } else {
            console.error('Graphical Model Editor not initialized');
            alert('Graphical Model Editor is not available. Please refresh the page.');
        }
    }

    private updateEditGraphicalModelButtonVisibility(): void {
        this.editGraphicalModelButton.hidden = !this.graphicalModelLoadedInSession && !this.ecoreGraphicalModel;
        this.createGraphicalModelButton.classList.toggle('sidebar-button--primary', this.editGraphicalModelButton.hidden
            && (!this.isEcoreWorkspace || !this.metamodelLoadedInSession));
    }

    private updateSaveMetamodelButtonVisibility(): void {
        this.saveMetamodelButton.hidden = !this.metamodelLoadedInSession || this.isEcoreWorkspace;
        this.modelHint.hidden = this.metamodelLoadedInSession;
        this.modelHint.textContent = this.isEcoreWorkspace
            ? 'Apply the Ecore files in the source editor to continue.'
            : 'Load a JSON model or select related .ecore files together.';
    }

    private updateCreateMappingModelButtonState(): void {
        this.updateSaveMetamodelButtonVisibility();
        this.updateEditGraphicalModelButtonVisibility();
        this.updateProjectButtons();
        const shouldShow = this.metamodelLoadedInSession;
        const ecoreMode = this.isEcoreWorkspace;
        const model = this.ecoreGraphicalModel;
        const classNames = this.getScopedMappingClasses();
        this.getToolbar()?.setGraphicalCreationClasses(
            ecoreMode ? (shouldShow ? classNames : []) : undefined,
            shouldShow ? model?.creationContainers : undefined
        );
        this.graphicalClassSection.hidden = !shouldShow || !ecoreMode;
        this.chooseClassesButton.classList.toggle('sidebar-button--primary', classNames.length === 0);
        this.graphicalClassStatus.textContent = model
            ? `${model.name} · ${classNames.length} of ${model.classNames.length} classes available`
            : 'Choose which classes appear in mappings and the instance palette.';
        window.globalShapeMappingDialog?.setGraphicalModelScope(
            shouldShow && this.ecoreSourceName && model
                ? {
                    storageKey: `shapeMappings:ecore:${JSON.stringify([this.ecoreSourceName, model.name])}`,
                    classNames: new Set(classNames),
                    shapes: model.shapes
                }
                : undefined
        );
        this.savedMappingModelsContainer.hidden = !shouldShow || (ecoreMode && classNames.length === 0)
            || this.savedMappingModelsList.childElementCount === 0;
        this.updateEditMappingButtonVisibility();
    }

    public applyEditedGraphicalProfile(name: string, content: string): boolean {
        const workspace = this.ecoreSourceName;
        if (!workspace || this.ecoreGraphicalModel?.name !== name) return false;
        this.ecoreGraphicalModel = this.readEcoreGraphicalModel({ name, content });
        this.cancelEcoreDraftSave();
        this.addLoadedMetamodel(this.createEcoreDraft(workspace));
        this.updateCreateMappingModelButtonState();
        return true;
    }

    public markGraphicalModelLoaded(): void {
        this.graphicalModelLoadedInSession = true;
        this.updateEditGraphicalModelButtonVisibility();
        this.updateCreateMappingModelButtonState();
    }

    private openShapeMappingDialog(mode: 'create' | 'edit' = 'create'): void {
        const mappingDialog = window.globalShapeMappingDialog;
        if (!mappingDialog) {
            alert('Shape Mapping Dialog is not available. Please refresh the page.');
            return;
        }
        const inputs = this.getMappingInputs();
        if (inputs) {
            mappingDialog.show(inputs.classNames, inputs.shapes, mode);
        }
    }

    private getConcreteMappingClasses(): string[] {
        return this.getToolbar()?.getConcreteClasses() ?? [];
    }

    private getToolbar(): EcoreToolbar | undefined {
        return (window as Window & { globalToolbar?: EcoreToolbar }).globalToolbar;
    }

    private getScopedMappingClasses(): string[] {
        const concrete = new Set(this.getConcreteMappingClasses());
        return this.ecoreGraphicalModel?.classNames.filter(name => concrete.has(name)) ?? [];
    }

    private getMappingInputs(reloading = false): { classNames: string[]; shapes: Map<string, GraphicalElement> } | undefined {
        if (this.ecoreSourceName) {
            const model = this.ecoreGraphicalModel;
            const classNames = this.getScopedMappingClasses();
            if (!this.metamodelLoadedInSession || !model || classNames.length === 0) {
                alert('Apply the Ecore files and choose at least one graphically represented class first.');
                return undefined;
            }
            return { classNames, shapes: model.shapes };
        }
        const editor = window.globalGraphicalModelEditor;
        if (!editor && !reloading) {
            alert('Graphical Model Editor is not available. Please refresh the page.');
            return undefined;
        }
        const shapes = editor?.getSavedShapes() ?? new Map<string, GraphicalElement>();
        if (!reloading && shapes.size === 0) {
            alert('No graphical shapes found. Please create and save shapes in the Graphical Model Editor first.');
            return undefined;
        }
        const classNames = this.getConcreteMappingClasses();
        return { classNames: reloading ? classNames : classNames.filter(name => !this.looksLikeRootClass(name)), shapes };
    }

    public updateEditMappingButtonVisibility(): void {
        const hasMappings = (window.globalShapeMappingDialog?.getMappings().size ?? 0) > 0;
        const classSelectionReady = !this.isEcoreWorkspace || this.getScopedMappingClasses().length > 0;
        const shapes = this.isEcoreWorkspace ? this.ecoreGraphicalModel?.shapes : window.globalGraphicalModelEditor?.getSavedShapes();
        const canEdit = hasMappings && this.metamodelLoadedInSession && classSelectionReady;
        const canCreate = this.metamodelLoadedInSession && classSelectionReady && !!shapes?.size;
        this.editMappingButton.hidden = !canEdit;
        this.mapShapesBtn.disabled = !canCreate;
        this.mapShapesBtn.classList.toggle('sidebar-button--primary', !canEdit);
        this.mappingHint.textContent = !this.metamodelLoadedInSession ? 'Load or create a metamodel first.'
            : !classSelectionReady ? 'Choose which classes should appear in diagrams.'
                : !shapes?.size && !canEdit ? 'Create and save shapes in the graphical model first.'
                    : 'Connect metamodel classes to shapes.';
        this.updateWorkflowHighlight();
    }

    private async saveInstance(): Promise<void> {
        if (!this.actionDispatcher) {
            alert('Action dispatcher not available');
            return;
        }

        try {   
            const diagram = this.instanceDiagrams.find(entry => entry.id === this.activeDiagramId);
            const basename = diagram?.name.replace(/[<>:"/\\|?*\x00-\x1f]/g, '-').replace(/[. ]+$/, '') || 'diagram';
            const filename = prompt('Enter a filename for the active diagram', `${basename}.json`);
            if (!filename) {
                return;
            }

            const action = SaveInstanceAction.create(filename);
            await this.actionDispatcher.dispatch(action);
        } catch (error) {
            console.error('Error saving instance:', error);
            alert('Error saving instance: ' + error);
        }
    }

    private loadInstance(): void {
        if (!this.actionDispatcher) {
            console.warn('Action dispatcher not available');
            return;
        }
        const fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.accept = '.json';
        fileInput.style.display = 'none';

        fileInput.addEventListener('change', async (event) => {
            const target = event.target as HTMLInputElement;
            const file = target.files?.[0];
            if (!file) return;
            try {
                const content = await file.text();
                if (await this.runDiagramCommand({ command: 'load', filename: file.name, content })) {
                    this.addLoadedInstance({ name: file.name, content });
                }
            } catch (e) {
                console.error('Error loading instance model:', e);
                alert('Error loading instance model: ' + e);
            }
        });

        document.body.appendChild(fileInput);
        fileInput.click();
        document.body.removeChild(fileInput);
    }

    private addLoadedInstance(entry: { name: string; content: string }): void {
        const current = this.getStoredInstances();
        const without = current.filter(e => e.name !== entry.name);
        const next = [entry, ...without].slice(0, LeftSidebar.MAX_STORED);
        try {
            localStorage.setItem(LeftSidebar.INSTANCE_STORAGE_KEY, JSON.stringify(next));
        } catch (e) {
        }
        this.renderLoadedInstances();
    }

    private getStoredInstances(): Array<{ name: string; content: string }> {
        try {
            const raw = localStorage.getItem(LeftSidebar.INSTANCE_STORAGE_KEY);
            if (!raw) return [];
            const arr = JSON.parse(raw);
            if (!Array.isArray(arr)) return [];
            return arr
                .filter(x => x && typeof x.name === 'string' && typeof x.content === 'string')
                .map(x => ({ name: x.name as string, content: x.content as string }));
        } catch {
            return [];
        }
    }

    private renderLoadedInstances(): void {
        this.renderRecentFiles(this.loadedInstancesContainer, this.loadedInstancesList, this.getStoredInstances(),
            name => this.reloadInstanceFromStorage(name), name => this.deleteStoredInstance(name), this.instanceSectionVisible);
    }

    private async reloadInstanceFromStorage(name: string): Promise<void> {
        if (!this.actionDispatcher) return;
        const items = this.getStoredInstances();
        const match = items.find(e => e.name === name);
        if (!match) return;

        if (await this.runDiagramCommand({ command: 'load', filename: match.name, content: match.content })) {
            this.addLoadedInstance(match);
        }
    }

    private deleteStoredInstance(name: string): void {
        const current = this.getStoredInstances();
        const next = current.filter(e => e.name !== name);
        try {
            localStorage.setItem(LeftSidebar.INSTANCE_STORAGE_KEY, JSON.stringify(next));
        } catch (e) {
        }
        this.renderLoadedInstances();
    }
}


