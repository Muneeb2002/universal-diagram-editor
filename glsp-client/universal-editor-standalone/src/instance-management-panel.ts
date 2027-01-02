/**
 * @author Abigail Sotomayor <s205720@dtu.dk>
 */
import { GLSPActionDispatcher } from '@eclipse-glsp/client';
import { DeleteElementOperation } from '@eclipse-glsp/protocol';
import {
    createRequestInstancesOverviewAction,
    InstanceOverviewEntry,
    InstancesOverviewResponse,
    ClassInfo,
    SetInstanceAttributeAction,
    createSetInstanceAttributeAction,
    moveStackedLaneAction
} from './ecore-client-actions';
import type { EcoreToolbar } from './ecore-toolbar';

export class InstanceManagementPanel {
    private root: HTMLDivElement | null = null;
    private instancesContainer: HTMLDivElement | null = null;
    private readonly resizeHandle = document.createElement('div');
    private resizeDrag?: AbortController;
    private height = 350;
    private readonly onViewportResize = (): void => this.setHeight(this.height);
    private instances: InstanceOverviewEntry[] = [];
    private renderedOverview?: string;
    private diagramRevision = 0;
    private attributeDialog?: HTMLDialogElement;
    private requestCounter = 0;
    private pendingRequests: Map<string, {
        resolve: (instances: InstanceOverviewEntry[]) => void;
        reject: (error: any) => void;
        timeoutHandle: number;
    }> = new Map();

    constructor(private readonly dispatcher: GLSPActionDispatcher, private readonly toolbar: EcoreToolbar) {}

    public show(): void {
        if (!this.root) {
            this.create();
        }

        if (this.root && !document.body.contains(this.root)) {
            document.body.appendChild(this.root);
        }

        document.body.classList.add('instance-panel-open');
        this.setHeight(this.height);
        window.addEventListener('resize', this.onViewportResize);

        this.refreshInstances();
    }

    public hide(): void {
        this.attributeDialog?.close();
        this.resizeDrag?.abort();
        if (this.root && document.body.contains(this.root)) {
            document.body.removeChild(this.root);
        }

        window.removeEventListener('resize', this.onViewportResize);
        document.body.classList.remove('instance-panel-open');
        document.body.style.setProperty('--bottom-panel-height', '0px');
        document.body.style.paddingBottom = '0px';
    }

    public isVisible(): boolean {
        return this.root !== null && document.body.contains(this.root);
    }

    public resetDiagram(): void {
        this.diagramRevision++;
        this.attributeDialog?.close();
        this.instances = [];
        this.renderedOverview = undefined;
        this.instancesContainer?.replaceChildren();
    }

    public refreshInstances(): void {
        const revision = this.diagramRevision;
        this.requestInstancesOverview().then(instances => {
            if (!this.isVisible() || revision !== this.diagramRevision) return;
            const visible = instances.filter(inst => !inst.hidden);
            // A move changes geometry only. Keep the existing fields and their focus when
            // the list of instances and the definitions used by its editors are the same.
            const overview = JSON.stringify([visible, this.toolbar.getClassInfo(), this.toolbar.getEnumNames(), this.toolbar.getEnums()]);
            if (overview === this.renderedOverview) return;
            this.instances = visible;
            this.renderInstances();
            this.renderedOverview = overview;
        }).catch(error => {
            console.error('Error refreshing instances:', error);
        });
    }

    private requestInstancesOverview(): Promise<InstanceOverviewEntry[]> {
        const requestId = `instances-${++this.requestCounter}`;
        
        const promise = new Promise<InstanceOverviewEntry[]>((resolve, reject) => {
            const timeoutHandle = window.setTimeout(() => {
                this.pendingRequests.delete(requestId);
                reject(new Error('Timed out waiting for instances overview response'));
            }, 5000);

            this.pendingRequests.set(requestId, {
                resolve,
                reject,
                timeoutHandle
            });
        });

        this.dispatcher.dispatch(createRequestInstancesOverviewAction(requestId))
            .catch(error => {
                const pending = this.pendingRequests.get(requestId);
                if (pending) {
                    window.clearTimeout(pending.timeoutHandle);
                    this.pendingRequests.delete(requestId);
                    pending.reject(error);
                }
            });

        return promise;
    }

    public async openAttributeEditor(instanceId: string): Promise<void> {
        if (this.attributeDialog?.open) return;

        const dialog = document.createElement('dialog');
        this.attributeDialog = dialog;
        dialog.className = 'dialog-container instance-attribute-dialog';
        dialog.setAttribute('aria-labelledby', 'instance-attribute-dialog-title');
        const title = document.createElement('h2');
        title.className = 'dialog-title';
        title.id = 'instance-attribute-dialog-title';
        title.textContent = 'Edit attributes';
        const identifier = document.createElement('p');
        identifier.className = 'dialog-input-hint';
        identifier.textContent = instanceId;

        const form = document.createElement('form');
        const fields = document.createElement('div');
        fields.className = 'instance-attribute-dialog-fields';
        const status = document.createElement('p');
        status.setAttribute('role', 'status');
        status.textContent = 'Loading attributes…';
        const actions = document.createElement('div');
        actions.className = 'dialog-buttons';
        const remove = document.createElement('button');
        remove.type = 'button';
        remove.className = 'dialog-button dialog-button-danger';
        remove.textContent = 'Delete';
        remove.disabled = true;
        const cancel = document.createElement('button');
        cancel.type = 'button';
        cancel.className = 'dialog-button dialog-button-secondary';
        cancel.textContent = 'Cancel';
        cancel.addEventListener('click', () => dialog.close());
        const save = document.createElement('button');
        save.type = 'submit';
        save.className = 'dialog-button dialog-button-primary';
        save.textContent = 'Save';
        save.disabled = true;
        actions.append(remove, cancel, save);
        form.append(fields, status, actions);
        dialog.append(title, identifier, form);
        dialog.addEventListener('close', () => {
            if (this.attributeDialog === dialog) this.attributeDialog = undefined;
            dialog.remove();
        }, { once: true });

        document.body.append(dialog);
        dialog.showModal();
        try {
            const instance = (await this.requestInstancesOverview()).find(entry => entry.id === instanceId && !entry.hidden);
            if (!dialog.open) return;
            if (!instance) {
                status.textContent = 'This instance is no longer available.';
                return;
            }
            identifier.textContent = `${instance.id} · ${instance.className}`;
            const editor = this.createAttributeFields(instance, false);
            fields.append(editor.element);
            status.hidden = true;
            save.disabled = !editor.hasFields;
            remove.disabled = false;
            fields.querySelector<HTMLElement>('input, select')?.focus();
            dialog.addEventListener('cancel', event => { if (cancel.disabled) event.preventDefault(); });
            const finishAction = async (operation: () => Promise<void>, fallbackMessage: string): Promise<void> => {
                save.disabled = true;
                remove.disabled = true;
                cancel.disabled = true;
                try {
                    await operation();
                    dialog.close();
                } catch (error) {
                    status.hidden = false;
                    status.textContent = error instanceof Error ? error.message : fallbackMessage;
                    save.disabled = !editor.hasFields;
                    remove.disabled = false;
                    cancel.disabled = false;
                }
            };
            remove.addEventListener('click', () => {
                if (!confirm(`Are you sure you want to delete "${instanceId}"?`)) return;
                void finishAction(async () => {
                    await this.dispatcher.dispatch(DeleteElementOperation.create([instanceId]));
                    const instances = await this.requestInstancesOverview();
                    if (instances.some(entry => entry.id === instanceId)) {
                        throw new Error(`Could not delete "${instanceId}".`);
                    }
                }, 'Could not delete this instance.');
            });
            form.addEventListener('submit', async event => {
                event.preventDefault();
                if (save.disabled) return;
                const changes = editor.readChanges();
                if (!changes) return;
                await finishAction(async () => {
                    for (const change of changes) await this.dispatcher.dispatch(change);
                    if (changes.length) {
                        const saved = (await this.requestInstancesOverview()).find(entry => entry.id === instanceId);
                        const failed = changes.find(change => JSON.stringify(saved?.attributes?.[change.attributeName] ?? null)
                            !== JSON.stringify(change.value));
                        if (!saved || failed) throw new Error(failed ? `Could not save ${failed.attributeName}.` : 'Instance no longer available.');
                    }
                }, 'Could not save attributes.');
            });
        } catch (error) {
            status.textContent = error instanceof Error ? error.message : 'Could not load attributes.';
        }
    }

    public handleInstancesOverviewResponse(response: InstancesOverviewResponse): void {
        const pending = this.pendingRequests.get(response.requestId);
        if (!pending) {
            return;
        }

        window.clearTimeout(pending.timeoutHandle);
        this.pendingRequests.delete(response.requestId);

        if (response.success && response.instances) {
            pending.resolve(response.instances);
        } else {
            if (response.message === 'No active instance model') {
                pending.resolve([]);
            } else {
                pending.reject(new Error(response.message || 'Failed to get instances overview'));
            }
        }
    }

    private create(): void {
        this.root = document.createElement('div');
        this.root.id = 'instance-management-panel';
        this.root.style.cssText = `
            position: fixed;
            bottom: 0;
            left: var(--left-sidebar-width, 0px);
            right: 0;
            height: var(--bottom-panel-height);
            box-sizing: border-box;
            background: white;
            border-top: 2px solid #007acc;
            box-shadow: 0 -2px 10px rgba(0,0,0,0.1);
            z-index: 900;
            display: flex;
            flex-direction: column;
            font-family: Arial, sans-serif;
        `;

        const header = document.createElement('div');
        header.style.cssText = `
            padding: 12px 16px;
            background: #f5f5f5;
            border-bottom: 1px solid #ddd;
            font-weight: bold;
            font-size: 16px;
            color: #333;
        `;

        const title = document.createElement('div');
        title.textContent = 'Diagram Elements';
        header.appendChild(title);

        this.configureResizeHandle();
        this.root.append(this.resizeHandle, header);

        this.instancesContainer = document.createElement('div');
        this.instancesContainer.id = 'instance-management-list';
        this.instancesContainer.style.cssText = `
            flex: 1;
            overflow-y: auto;
            padding: 10px;
        `;
        this.root.appendChild(this.instancesContainer);
    }

    private setHeight(height: number): void {
        const max = Math.floor(window.innerHeight * 0.8);
        const min = Math.min(120, max);
        this.height = Math.min(max, Math.max(min, height));
        const value = `${this.height}px`;
        document.body.style.setProperty('--bottom-panel-height', value);
        document.body.style.paddingBottom = value;
        this.resizeHandle.setAttribute('aria-valuemin', String(min));
        this.resizeHandle.setAttribute('aria-valuemax', String(max));
        this.resizeHandle.setAttribute('aria-valuenow', String(this.height));
    }

    private configureResizeHandle(): void {
        const handle = this.resizeHandle;
        handle.className = 'instance-panel-resize-handle';
        handle.tabIndex = 0;
        handle.setAttribute('role', 'separator');
        handle.setAttribute('aria-label', 'Resize Diagram Elements panel');
        handle.setAttribute('aria-orientation', 'horizontal');
        handle.setAttribute('aria-controls', 'instance-management-list');

        handle.addEventListener('pointerdown', event => {
            if (!event.isPrimary || event.button !== 0) return;
            event.preventDefault();
            handle.focus({ preventScroll: true });
            handle.setPointerCapture(event.pointerId);
            this.resizeDrag?.abort();
            const drag = new AbortController();
            this.resizeDrag = drag;
            const { pointerId, clientY: startY } = event;
            const startHeight = this.height;
            const options = { capture: true, signal: drag.signal };
            const stopDrag = (pointer: PointerEvent): void => {
                if (pointer.pointerId === pointerId) drag.abort();
            };
            window.addEventListener('pointermove', pointer => {
                if (pointer.pointerId !== pointerId) return;
                pointer.stopPropagation();
                this.setHeight(startHeight + startY - pointer.clientY);
            }, options);
            window.addEventListener('pointerup', stopDrag, options);
            window.addEventListener('pointercancel', stopDrag, options);
            window.addEventListener('blur', () => drag.abort(), options);
        });
        handle.addEventListener('keydown', event => {
            const heights: Record<string, number> = {
                ArrowUp: this.height + 24,
                ArrowDown: this.height - 24,
                Home: 0,
                End: window.innerHeight
            };
            const nextHeight = heights[event.key];
            if (typeof nextHeight !== 'number') return;
            event.preventDefault();
            event.stopPropagation();
            this.setHeight(nextHeight);
        });
    }

    private renderInstances(): void {
        if (!this.instancesContainer) {
            return;
        }

        this.instancesContainer.innerHTML = '';

        if (this.instances.length === 0) {
            const emptyMsg = document.createElement('div');
            emptyMsg.textContent = 'No instances created yet.';
            emptyMsg.style.cssText = `
                text-align: center;
                color: #999;
                padding: 40px;
                font-style: italic;
            `;
            this.instancesContainer.appendChild(emptyMsg);
            return;
        }

        this.instances.forEach(instance => {
            const card = this.createInstanceCard(instance);
            this.instancesContainer!.appendChild(card);
        });
    }

    private collectAllAttributes(className: string): Array<{ attr: ClassInfo['attributes'][number]; sourceClass: string }> {
        const classes = new Map(this.toolbar.getClassInfo().map(info => [info.className, info]));
        const visited = new Set<string>();
        const attributes = new Map<string, { attr: ClassInfo['attributes'][number]; sourceClass: string }>();
        const collect = (name: string): void => {
            const info = classes.get(name);
            if (!info || visited.has(name)) return;
            visited.add(name);
            info.eSuperTypes?.forEach(collect);
            info.attributes.forEach(attr => attributes.set(attr.name, { attr, sourceClass: name }));
        };
        collect(className);
        return [...attributes.values()];
    }

    private createAttributeFields(instance: InstanceOverviewEntry, applyImmediately: boolean): {
        element: HTMLDivElement;
        hasFields: boolean;
        readChanges: () => SetInstanceAttributeAction[] | undefined;
    } {
        const element = document.createElement('div');
        const enumNames = this.toolbar.getEnumNames();
        const fields = this.collectAllAttributes(instance.className).map(({ attr, sourceClass }) => {
            const current = instance.attributes?.[attr.name];
            const multiple = attr.upperBound > 1 || attr.upperBound === -1;
            const boolean = attr.type === 'EBoolean' || attr.type === 'boolean';
            const isEnum = enumNames.includes(attr.type);
            const options = boolean ? ['true', 'false'] : isEnum ? this.toolbar.getEnumLiterals(attr.type) : undefined;
            const label = document.createElement('label');
            label.className = 'instance-attribute-field';
            const name = document.createElement('span');
            name.textContent = attr.name;
            if (sourceClass !== instance.className) {
                const inherited = document.createElement('small');
                inherited.textContent = sourceClass;
                name.append(inherited);
            }

            let field: HTMLInputElement | HTMLSelectElement;
            if (options && !multiple) {
                const select = document.createElement('select');
                select.add(new Option('(none)', ''));
                options.forEach(value => select.add(new Option(value, value)));
                const value = current == null ? '' : String(current);
                if (value && !options.includes(value)) select.add(new Option(value, value));
                select.value = value;
                field = select;
            } else {
                const input = document.createElement('input');
                input.type = 'text';
                input.value = current == null ? '' : Array.isArray(current) ? JSON.stringify(current) : String(current);
                input.placeholder = multiple ? 'JSON list' : attr.type;
                field = input;
            }
            field.className = 'dialog-input';
            label.append(name, field);
            element.append(label);

            let initial = field.value;
            const read = (): SetInstanceAttributeAction | null | undefined => {
                if (field.value === initial) return undefined;
                const text = field.value.trim();
                try {
                    const value = text === '' ? null : this.parseAttributeValue(text, attr, multiple, boolean, isEnum);
                    field.setCustomValidity('');
                    return createSetInstanceAttributeAction(instance.id, attr.name, value);
                } catch (error) {
                    field.setCustomValidity(error instanceof Error ? error.message : 'Invalid attribute value.');
                    field.reportValidity();
                    return null;
                }
            };
            field.addEventListener('input', () => field.setCustomValidity(''));
            if (applyImmediately) {
                field.addEventListener('change', () => {
                    const change = read();
                    if (change) {
                        initial = field.value;
                        void this.dispatcher.dispatch(change);
                    }
                });
                field.addEventListener('keydown', event => {
                    if (event instanceof KeyboardEvent && event.key === 'Enter') field.blur();
                });
            }
            return read;
        });

        if (!fields.length) {
            const empty = document.createElement('p');
            empty.className = 'dialog-input-hint';
            empty.textContent = 'This class has no attributes.';
            element.append(empty);
        }
        return {
            element,
            hasFields: fields.length > 0,
            readChanges: () => {
                const changes: SetInstanceAttributeAction[] = [];
                for (const read of fields) {
                    const change = read();
                    if (change === null) return undefined;
                    if (change) changes.push(change);
                }
                return changes;
            }
        };
    }

    private parseAttributeValue(
        text: string, attribute: ClassInfo['attributes'][number], multiple: boolean, boolean: boolean, isEnum: boolean
    ): unknown {
        if (multiple) {
            const values: unknown = JSON.parse(text);
            if (!Array.isArray(values)) throw new Error('Enter a JSON list.');
            return values;
        }
        if (isEnum) return text;
        if (boolean) return text === 'true';
        if (attribute.type === 'EInt' || attribute.type === 'ELong') {
            const number = Number(text);
            if (!Number.isSafeInteger(number)) throw new Error('Enter a whole number.');
            return number;
        }
        if (attribute.type === 'EDouble' || attribute.type === 'EFloat') {
            const number = Number(text);
            if (!Number.isFinite(number)) throw new Error('Enter a finite number.');
            return number;
        }
        return text;
    }

    private createInstanceCard(instance: InstanceOverviewEntry): HTMLDivElement {
        const card = document.createElement('div');
        card.style.cssText = `
            background: #f9f9f9;
            border: 1px solid #ddd;
            border-radius: 6px;
            margin-bottom: 10px;
            padding: 12px;
            transition: box-shadow 0.2s;
        `;
        card.addEventListener('mouseenter', () => {
            card.style.boxShadow = '0 2px 4px rgba(0,0,0,0.1)';
        });
        card.addEventListener('mouseleave', () => {
            card.style.boxShadow = 'none';
        });

        const header = document.createElement('div');
        header.style.cssText = `
            display: flex;
            justify-content: space-between;
            align-items: center;
            margin-bottom: 12px;
        `;

        const instanceInfo = document.createElement('div');
        instanceInfo.style.cssText = 'flex: 1;';
        
        const instanceId = document.createElement('div');
        instanceId.textContent = instance.id;
        instanceId.style.cssText = 'font-weight: bold; color: #333; font-size: 14px;';
        instanceInfo.appendChild(instanceId);

        const className = document.createElement('div');
        className.textContent = `Class: ${instance.className}`;
        className.style.cssText = 'font-size: 12px; color: #666; margin-top: 2px;';
        instanceInfo.appendChild(className);

        header.appendChild(instanceInfo);

        const actionButtons = document.createElement('div');
        actionButtons.style.cssText = 'display: flex; gap: 6px; flex-wrap: wrap; align-items: center;';

        const order = instance.laneOrder;
        if (order && order.count > 1) {
            const lanePosition = document.createElement('span');
            lanePosition.textContent = `Lane ${order.index + 1} of ${order.count}`;
            lanePosition.style.fontSize = '12px';
            actionButtons.appendChild(lanePosition);
            for (const direction of ['up', 'down'] as const) {
                const moveButton = document.createElement('button');
                moveButton.type = 'button';
                moveButton.textContent = direction === 'up' ? 'Move lane up' : 'Move lane down';
                moveButton.disabled = direction === 'up' ? order.index === 0 : order.index === order.count - 1;
                moveButton.addEventListener('click', () => {
                    void this.dispatcher.dispatch(moveStackedLaneAction(instance.id, direction));
                });
                actionButtons.appendChild(moveButton);
            }
        }

        const setContainerBtn = document.createElement('button');
        setContainerBtn.textContent = 'Set Container';
        setContainerBtn.style.cssText = `
            padding: 6px 12px;
            background: #007acc;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 11px;
        `;
        setContainerBtn.addEventListener('click', () => {
            const toolbar = (window as any).globalToolbar;
            if (toolbar && toolbar.setContainer) {
                toolbar.setContainer(instance.id, instance.className);
            }
        });
        actionButtons.appendChild(setContainerBtn);

        const deleteBtn = document.createElement('button');
        deleteBtn.textContent = 'Delete';
        deleteBtn.style.cssText = `
            padding: 6px 12px;
            background: #007acc;
            color: white;
            border: none;
            border-radius: 4px;
            cursor: pointer;
            font-size: 11px;
        `;
        deleteBtn.addEventListener('click', () => {
            const confirmed = confirm(`Are you sure you want to delete "${instance.id}"?`);
            if (confirmed) {
                this.dispatcher.dispatch(DeleteElementOperation.create([instance.id]));
            }
        });
        actionButtons.appendChild(deleteBtn);

        header.appendChild(actionButtons);
        card.appendChild(header);

        const attributesSection = document.createElement('div');
        const attributesTitle = document.createElement('h4');
        attributesTitle.className = 'instance-attributes-heading';
        attributesTitle.textContent = 'Attributes';
        attributesSection.append(attributesTitle, this.createAttributeFields(instance, true).element);
        card.appendChild(attributesSection);

        return card;
    }
}

