import { xmlLanguage } from '@codemirror/lang-xml';
import type { ChangeSpec } from '@codemirror/state';
import type { EcoreModelElement } from './ecore-model-view';

interface ModelProperty {
    attribute: string;
    label: string;
    type?: 'boolean' | 'number' | 'reference';
    defaultValue?: string;
    min?: number;
    required?: boolean;
}

interface AttributeEdit {
    element: Element;
    attribute: string;
    value: string | null;
}

const typeReference: ModelProperty = { attribute: 'eType', label: 'Type reference', type: 'reference' };
const multiplicity: ModelProperty[] = [
    { attribute: 'lowerBound', label: 'Lower bound', type: 'number', defaultValue: '0', min: 0 },
    { attribute: 'upperBound', label: 'Upper bound (-1 for unlimited)', type: 'number', defaultValue: '1', min: -1 }
];
const properties: Record<string, ModelProperty[]> = {
    EPackage: [
        { attribute: 'nsURI', label: 'Namespace URI', required: true },
        { attribute: 'nsPrefix', label: 'Namespace prefix' }
    ],
    EClass: [
        { attribute: 'abstract', label: 'Abstract', type: 'boolean' },
        { attribute: 'interface', label: 'Interface', type: 'boolean' },
        { attribute: 'eSuperTypes', label: 'Supertype references', type: 'reference' }
    ],
    EDataType: [{ attribute: 'instanceClassName', label: 'Instance class name' }],
    EEnumLiteral: [
        { attribute: 'value', label: 'Value', type: 'number', defaultValue: '0' },
        { attribute: 'literal', label: 'Literal' }
    ],
    EAttribute: [
        { ...typeReference, required: true }, ...multiplicity,
        { attribute: 'defaultValueLiteral', label: 'Default value' }
    ],
    EReference: [
        { ...typeReference, required: true }, ...multiplicity,
        { attribute: 'containment', label: 'Containment', type: 'boolean' },
        { attribute: 'eOpposite', label: 'Opposite reference', type: 'reference' }
    ],
    EOperation: [typeReference, ...multiplicity],
    EParameter: [typeReference, ...multiplicity]
};

function attributeFor(element: Element, property: ModelProperty): { element: Element; attribute: string } | undefined {
    const { attribute } = property;
    if (property.type === 'reference') {
        const children = Array.from(element.children);
        const generic = attribute === 'eType' ? 'eGenericType' : attribute === 'eSuperTypes' ? 'eGenericSuperTypes' : undefined;
        if (children.some(child => child.localName === generic)) return undefined;
        const references = children.filter(child => child.localName === attribute);
        if (references.length && !element.hasAttribute(attribute)) {
            return references.length === 1 && references[0].hasAttribute('href')
                ? { element: references[0], attribute: 'href' } : undefined;
        }
    }
    return { element, attribute };
}

export function showEcoreModelProperties(
    target: EcoreModelElement, host: HTMLElement, onSave: (edits: AttributeEdit[]) => void
): HTMLDialogElement {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog-container ecore-model-properties';
    const title = document.createElement('h2');
    title.className = 'dialog-title';
    title.id = 'ecore-model-properties-title';
    title.textContent = `Edit ${target.name}`;
    dialog.setAttribute('aria-labelledby', title.id);
    const form = document.createElement('form');
    const fields: ModelProperty[] = [{ attribute: 'name', label: 'Name', required: true }, ...(properties[target.kind] ?? [])];
    const readEdits: Array<() => AttributeEdit | undefined> = [];
    for (const property of fields) {
        const location = attributeFor(target.element, property);
        if (!location) continue;
        const group = document.createElement('label');
        group.className = 'dialog-input-group ecore-model-property';
        const label = document.createElement('span');
        label.className = 'dialog-label';
        label.textContent = property.label;
        const value = location.element.getAttribute(location.attribute) ?? property.defaultValue ?? '';
        const boolean = property.type === 'boolean';
        const input = document.createElement('input');
        input.className = boolean ? '' : 'dialog-input';
        input.type = boolean ? 'checkbox' : property.type === 'number' ? 'number' : 'text';
        input.required = property.required === true;
        if (property.min !== undefined) input.min = String(property.min);
        if (boolean) input.checked = value === 'true';
        else input.value = value;
        const initial = boolean ? String(input.checked) : input.value;
        readEdits.push(() => {
            const current = boolean ? String(input.checked) : input.value;
            return current === initial ? undefined : { ...location, value: current || null };
        });
        group.append(label, input);
        form.append(group);
    }

    const buttons = document.createElement('div');
    buttons.className = 'dialog-buttons';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    const save = document.createElement('button');
    save.type = 'submit';
    save.className = 'ecore-source-apply';
    save.textContent = 'Save changes';
    buttons.append(cancel, save);
    form.append(buttons);
    form.addEventListener('submit', event => {
        event.preventDefault();
        const edits = readEdits.flatMap(read => read() ?? []);
        onSave(edits);
        dialog.close();
    });
    dialog.addEventListener('close', () => dialog.remove(), { once: true });
    dialog.append(title, form);
    host.append(dialog);
    dialog.showModal();
    return dialog;
}

function escapeAttribute(value: string, quote: string): string {
    const escaped = value.replace(/&/g, '&amp;').replace(/</g, '&lt;')
        .replace(/\r/g, '&#13;').replace(/\n/g, '&#10;').replace(/\t/g, '&#9;');
    return quote === "'" ? escaped.replace(/'/g, '&apos;') : escaped.replace(/"/g, '&quot;');
}

export function modelAttributeChanges(source: string, edits: AttributeEdit[]): ChangeSpec[] {
    if (!edits.length) return [];
    const xmlDocument = edits[0].element.ownerDocument;
    const elements = Array.from(xmlDocument.getElementsByTagName('*'));
    const openingTags: ReturnType<typeof xmlLanguage.parser.parse>['topNode'][] = [];
    const changes: Array<{ from: number; to: number; insert: string }> = [];
    // Locate the original attribute tokens so comments, prefixes, and formatting can stay in place.
    xmlLanguage.parser.parse(source).iterate({
        enter(node) {
            if (node.name === 'OpenTag' || node.name === 'SelfClosingTag') openingTags.push(node.node);
        }
    });
    if (openingTags.length !== elements.length) throw new Error('The model could not be matched to the XML source.');

    for (const edit of edits) {
        const tag = openingTags[elements.indexOf(edit.element)];
        const tagName = tag?.getChild('TagName');
        if (!tagName || source.slice(tagName.from, tagName.to) !== edit.element.tagName) {
            throw new Error('The selected element could not be matched to the XML source.');
        }
        const attribute = tag.getChildren('Attribute').find(node => {
            const name = node.getChild('AttributeName');
            return name && source.slice(name.from, name.to) === edit.attribute;
        });
        const value = attribute?.getChild('AttributeValue');
        if (attribute && edit.value === null) {
            let from = attribute.from;
            while (from > tag.from && /[ \t]/.test(source[from - 1])) from--;
            changes.push({ from, to: attribute.to, insert: '' });
        } else if (value && edit.value !== null) {
            changes.push({ from: value.from + 1, to: value.to - 1, insert: escapeAttribute(edit.value, source[value.from]) });
        } else if (edit.value !== null) {
            const from = (tag.getChild('EndTag') ?? tag.getChild('SelfCloseEndTag'))!.from;
            changes.push({ from, to: from, insert: ` ${edit.attribute}="${escapeAttribute(edit.value, '"')}"` });
        }
    }
    return changes.sort((left, right) => left.from - right.from);
}
