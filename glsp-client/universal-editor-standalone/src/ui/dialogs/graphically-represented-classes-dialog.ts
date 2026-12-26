export function chooseGraphicallyRepresentedClasses(
    classNames: readonly string[], initialSelection: readonly string[]
): Promise<string[] | undefined> {
    const dialog = document.createElement('dialog');
    dialog.className = 'dialog-container graphical-class-selection-dialog';
    dialog.setAttribute('aria-labelledby', 'graphical-class-selection-title');
    const title = document.createElement('h2');
    title.className = 'dialog-title';
    title.id = 'graphical-class-selection-title';
    title.textContent = 'Graphically Represented Classes';

    const filter = document.createElement('input');
    filter.type = 'search';
    filter.className = 'dialog-input';
    filter.placeholder = 'Filter classes';
    filter.setAttribute('aria-label', 'Filter classes');
    const list = document.createElement('div');
    list.className = 'graphical-class-checklist';
    list.setAttribute('role', 'group');
    list.setAttribute('aria-label', 'Metamodel classes');
    const initial = new Set(initialSelection);
    const choices = classNames.map(name => {
        const label = document.createElement('label');
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = initial.has(name);
        label.append(checkbox, name);
        list.append(label);
        return { name, label, checkbox };
    });
    const empty = document.createElement('p');
    empty.textContent = 'No matching classes.';
    empty.hidden = choices.length > 0;
    list.append(empty);
    filter.addEventListener('input', () => {
        const query = filter.value.trim().toLowerCase();
        choices.forEach(({ name, label }) => { label.hidden = !name.toLowerCase().includes(query); });
        empty.hidden = choices.some(({ label }) => !label.hidden);
    });

    const selection = (): string[] => choices.filter(({ checkbox }) => checkbox.checked).map(({ name }) => name);
    const count = document.createElement('span');
    count.className = 'graphical-class-count';
    count.setAttribute('role', 'status');
    const updateCount = (): void => { count.textContent = `${selection().length} of ${choices.length} selected`; };
    list.addEventListener('change', updateCount);
    updateCount();

    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'dialog-button dialog-button-secondary';
    cancel.textContent = 'Cancel';
    cancel.addEventListener('click', () => dialog.close());
    const save = document.createElement('button');
    save.type = 'button';
    save.className = 'dialog-button dialog-button-primary';
    save.textContent = 'Save Selection';
    save.addEventListener('click', () => dialog.close('save'));
    const actions = document.createElement('div');
    actions.className = 'dialog-buttons';
    actions.append(count, cancel, save);

    dialog.append(title, filter, list, actions);
    return new Promise(resolve => {
        dialog.addEventListener('close', () => {
            const result = dialog.returnValue === 'save' ? selection() : undefined;
            dialog.remove();
            resolve(result);
        }, { once: true });
        document.body.append(dialog);
        dialog.showModal();
    });
}
