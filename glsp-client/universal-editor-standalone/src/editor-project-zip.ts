import { strToU8, unzipSync, zipSync } from 'fflate';
import type { ShapeMapping } from './ui/dialogs/shape-mapping-dialog';

export interface ProjectFile {
    filename: string;
    content: string;
}

export interface EditorProjectFiles {
    metamodels: ProjectFile[];
    graphicalModel?: ProjectFile;
    mappings?: ProjectFile;
    diagrams: ProjectFile[];
}

const folderExtensions = {
    metamodels: /\.(ecore|json)$/i,
    'visual-configurations': /\.(ecore|json)$/i,
    mappings: /\.json$/i,
    instances: /\.json$/i
};
type ProjectFolder = keyof typeof folderExtensions;
const maxBytes = 32 * 1024 * 1024;
const maxFiles = 256;

export async function readEditorProjectZip(file: File): Promise<EditorProjectFiles> {
    if (file.size > maxBytes) throw new Error('The ZIP is larger than 32 MB.');
    const entries = new Map<string, { folder: ProjectFolder; filename: string }>();
    const paths = new Set<string>();
    let root: string | undefined;
    let total = 0;
    const extracted = unzipSync(new Uint8Array(await file.arrayBuffer()), {
        filter: ({ name, originalSize }) => {
            const path = name.replace(/\\/g, '/').replace(/^\.\//, '');
            const parts = path.split('/');
            if (parts[0] === '__MACOSX' || path.endsWith('/')) return false;
            const index = parts.findIndex(part => Object.prototype.hasOwnProperty.call(folderExtensions, part.toLowerCase()));
            if (index < 0 || index > 1 || index === parts.length - 1) return false;
            const folder = parts[index].toLowerCase() as ProjectFolder;
            const filename = parts.slice(index + 1).join('/');
            if (!folderExtensions[folder].test(filename)) return false;
            if (/^[A-Za-z]:/.test(path) || parts.some(part => !part || part === '..' || part === '.')) {
                throw new Error(`Invalid file path in the ZIP: '${name}'.`);
            }
            const parent = parts.slice(0, index).join('/');
            if (root !== undefined && root !== parent) throw new Error('The ZIP contains more than one project folder.');
            root = parent;
            const normalized = `${folder}/${filename}`.toLowerCase();
            if (paths.has(normalized)) throw new Error(`The ZIP contains duplicate entries for '${filename}'.`);
            paths.add(normalized);
            total += originalSize;
            if (total > maxBytes || entries.size >= maxFiles) {
                throw new Error('The project exceeds 32 MB or 256 files after extraction.');
            }
            entries.set(name, { folder, filename });
            return true;
        }
    });
    const grouped: Record<ProjectFolder, ProjectFile[]> = {
        metamodels: [], 'visual-configurations': [], mappings: [], instances: []
    };
    const decoder = new TextDecoder('utf-8', { fatal: true });
    for (const [name, { folder, filename }] of entries) {
        try {
            grouped[folder].push({ filename, content: decoder.decode(extracted[name]) });
        } catch {
            throw new Error(`'${filename}' could not be read as UTF-8 text.`);
        }
    }
    if (!grouped.metamodels.length) throw new Error('Add a metamodel in the metamodels folder.');
    const json = grouped.metamodels.some(entry => /\.json$/i.test(entry.filename));
    if (json && grouped.metamodels.length !== 1) {
        throw new Error('Include either one JSON metamodel or the related .ecore files for a single metamodel.');
    }
    const single = (folder: 'visual-configurations' | 'mappings'): ProjectFile | undefined => {
        if (grouped[folder].length > 1) throw new Error(`Include one file in the ${folder} folder.`);
        return grouped[folder][0];
    };
    return {
        metamodels: grouped.metamodels,
        graphicalModel: single('visual-configurations'),
        mappings: single('mappings'),
        diagrams: grouped.instances.sort((left, right) =>
            Number(right.filename === 'diagram.json') - Number(left.filename === 'diagram.json'))
    };
}

export function readProjectMappings(file?: ProjectFile): ShapeMapping[] {
    if (!file) return [];
    const data: { mappings?: ShapeMapping[] } = JSON.parse(file.content);
    if (!Array.isArray(data?.mappings) || data.mappings.some(mapping =>
        !mapping || typeof mapping.className !== 'string' || !mapping.className.trim() ||
        typeof mapping.shapeId !== 'string' || !mapping.shapeId.trim() || typeof mapping.shapeConfig?.type !== 'string')) {
        throw new Error(`'${file.filename}' must contain a mappings list with classes, shape IDs and shape configurations.`);
    }
    return data.mappings;
}

export function downloadEditorProjectZip(project: EditorProjectFiles): void {
    let total = 0;
    let count = 0;
    const directory = (files: ProjectFile[]): Record<string, Uint8Array> => Object.fromEntries(files.map(file => {
        const content = strToU8(file.content);
        total += content.length;
        count++;
        if (total > maxBytes || count > maxFiles) {
            throw new Error('The current project exceeds the ZIP limit of 32 MB or 256 files.');
        }
        return [file.filename, content];
    }));
    const optional = (file?: ProjectFile): Record<string, Uint8Array> => directory(file ? [file] : []);
    const bytes = zipSync({
        metamodels: directory(project.metamodels),
        'visual-configurations': optional(project.graphicalModel),
        mappings: optional(project.mappings),
        instances: directory(project.diagrams)
    });
    const url = URL.createObjectURL(new Blob([bytes], { type: 'application/zip' }));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'diagram-project.zip';
    link.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
