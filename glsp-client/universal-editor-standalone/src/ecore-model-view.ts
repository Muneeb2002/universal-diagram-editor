const ECORE_NS = 'http://www.eclipse.org/emf/2002/Ecore';
const XSI_NS = 'http://www.w3.org/2001/XMLSchema-instance';

interface ModelItem {
    keyword: string;
    name: string;
    detail?: string;
    children?: ModelItem[];
    expanded?: boolean;
}

const elementKinds: Record<string, string> = {
    EPackage: 'EPackage',
    eSubpackages: 'EPackage',
    eSubPackages: 'EPackage',
    eOperations: 'EOperation',
    eParameters: 'EParameter',
    eLiterals: 'EEnumLiteral',
    eTypeParameters: 'ETypeParameter'
};

function readableReference(reference: string): string {
    const separator = reference.indexOf('#//');
    if (separator < 0) return reference;
    const location = reference.slice(0, separator);
    const name = reference.slice(separator + 3).split('/').join('.');
    if (!location || location === ECORE_NS) return name;
    const file = location.split('/').at(-1);
    return file?.endsWith('.ecore') ? `${file.slice(0, -6)}.${name}` : name;
}

function typedReference(element: Element, attribute: string): string {
    // Ecore may prefix a reference with its metaclass, as in "ecore:EDataType URI".
    const value = element.getAttribute(attribute)?.trim().split(/\s+/).at(-1);
    return value ? readableReference(value) : '';
}

function genericType(element: Element): string {
    const classifier = typedReference(element, 'eClassifier') || typedReference(element, 'eTypeParameter');
    const children = Array.from(element.children);
    const argumentsList = children.filter(child => child.localName === 'eTypeArguments').map(genericType);
    if (classifier) return argumentsList.length ? `${classifier}<${argumentsList.join(', ')}>` : classifier;
    const bound = children.find(child => child.localName === 'eUpperBound' || child.localName === 'eLowerBound');
    return bound ? `? ${bound.localName === 'eUpperBound' ? 'extends' : 'super'} ${genericType(bound)}` : '?';
}

function typeOf(element: Element): string {
    const generic = Array.from(element.children).find(child => child.localName === 'eGenericType');
    return generic ? genericType(generic) : typedReference(element, 'eType');
}

function multiplicity(element: Element): string {
    const lower = element.getAttribute('lowerBound') ?? '0';
    const upper = element.getAttribute('upperBound') ?? '1';
    return `[${lower}..${upper === '-1' ? '*' : upper}]`;
}

function toModelItem(element: Element): ModelItem | undefined {
    const kind = element.getAttributeNS(XSI_NS, 'type')?.split(':').at(-1) ??
        elementKinds[element.localName] ?? (element.namespaceURI === ECORE_NS ? element.localName : undefined);
    const name = element.getAttribute('name') || '(unnamed)';
    const children = (): ModelItem[] => Array.from(element.children).flatMap(child => {
        const item = toModelItem(child);
        return item ? [item] : [];
    });

    switch (kind) {
        case 'EPackage':
            return { keyword: 'package', name, children: children(), expanded: true };
        case 'EClass': {
            const genericSupers = Array.from(element.children).filter(child => child.localName === 'eGenericSuperTypes');
            const parents = genericSupers.length
                ? genericSupers.map(genericType)
                : (element.getAttribute('eSuperTypes') ?? '').split(/\s+/)
                    .filter(reference => reference && !reference.endsWith(':EClass')).map(readableReference);
            const keyword = element.getAttribute('interface') === 'true'
                ? 'interface' : element.getAttribute('abstract') === 'true' ? 'abstract class' : 'class';
            return { keyword, name, detail: parents.length ? `extends ${parents.join(', ')}` : undefined, children: children() };
        }
        case 'EEnum':
            return { keyword: 'enum', name, children: children() };
        case 'EDataType':
            return { keyword: 'datatype', name, detail: element.getAttribute('instanceClassName') ?? undefined, children: children() };
        case 'EEnumLiteral': {
            const value = element.getAttribute('value');
            const literal = element.getAttribute('literal');
            const detail = [value === null ? '' : `= ${value}`, literal && literal !== name ? JSON.stringify(literal) : ''].filter(Boolean).join(' ');
            return { keyword: 'literal', name, detail };
        }
        case 'EAttribute':
        case 'EReference':
        case 'EParameter': {
            const type = typeOf(element);
            const opposite = typedReference(element, 'eOpposite');
            const defaultValue = element.getAttribute('defaultValueLiteral');
            const keyword = kind === 'EAttribute' ? 'attribute' : kind === 'EParameter' ? 'parameter'
                : element.getAttribute('containment') === 'true' ? 'contains' : 'reference';
            const detail = [
                type ? `: ${type}` : '',
                multiplicity(element),
                opposite ? `opposite ${opposite}` : '',
                defaultValue !== null ? `= ${JSON.stringify(defaultValue)}` : ''
            ].filter(Boolean).join(' ');
            return { keyword, name, detail };
        }
        case 'EOperation': {
            const returnType = typeOf(element);
            return {
                keyword: 'operation', name: `${name}()`,
                detail: returnType ? `: ${returnType} ${multiplicity(element)}` : undefined, children: children()
            };
        }
        case 'ETypeParameter': {
            const bounds = Array.from(element.children).filter(child => child.localName === 'eBounds').map(genericType);
            return { keyword: 'type parameter', name, detail: bounds.length ? `extends ${bounds.join(' & ')}` : undefined };
        }
        default:
            return undefined;
    }
}

function renderItem(item: ModelItem): HTMLElement {
    const hasChildren = !!item.children?.length;
    const row = document.createElement(hasChildren ? 'summary' : 'div');
    row.className = 'ecore-model-row';
    const keyword = document.createElement('span');
    keyword.className = 'ecore-model-keyword';
    keyword.textContent = item.keyword;
    const name = document.createElement('strong');
    name.textContent = item.name;
    row.append(keyword, ' ', name);
    if (item.detail) {
        const detail = document.createElement('span');
        detail.className = 'ecore-model-detail';
        detail.textContent = item.detail;
        row.append(' ', detail);
    }
    if (!item.children?.length) return row;

    const details = document.createElement('details');
    details.open = !!item.expanded;
    const contents = document.createElement('div');
    contents.className = 'ecore-model-children';
    contents.append(...item.children.map(renderItem));
    details.append(row, contents);
    return details;
}

export function renderEcoreModel(source: string): HTMLElement {
    const xml = new DOMParser().parseFromString(source, 'application/xml');
    const root = xml.documentElement;
    const view = document.createElement('div');
    if (xml.doctype || xml.getElementsByTagNameNS('*', 'parsererror').length) {
        view.className = 'ecore-model-message';
        view.textContent = 'The file needs well-formed Ecore XML. Switch to XML to revise it.';
    } else if (root.localName !== 'EPackage' || root.namespaceURI !== ECORE_NS) {
        view.className = 'ecore-model-message';
        view.textContent = 'No Ecore package found in this file.';
    } else {
        const model = toModelItem(root);
        if (model) view.append(renderItem(model));
    }
    return view;
}
