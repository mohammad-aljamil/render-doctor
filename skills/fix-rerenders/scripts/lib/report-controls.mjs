// Serialized once into the offline report. No data parsing or external dependencies.
export function enableReport() {
  for (const group of document.querySelectorAll('[data-switch]')) {
    const buttons = group.querySelectorAll(':scope > .choices > button');
    const panes = group.querySelectorAll(':scope > [data-pane]');
    function select(selected) {
      buttons.forEach((button, i) => {
        button.setAttribute('aria-pressed', String(i === selected));
        panes[i].hidden = i !== selected;
      });
    }
    buttons.forEach((button, i) => button.addEventListener('click', () => select(i)));
    select(0);
  }

  for (const section of document.querySelectorAll('[data-components]')) {
    const body = section.querySelector('tbody');
    const rows = [...body.rows];
    const input = section.querySelector('input');
    const sort = section.querySelector('select');
    const count = section.querySelector('output');
    function filter() {
      const query = input.value.trim().toLowerCase();
      let matches = 0;
      for (const row of rows) {
        row.hidden = !row.cells[0].textContent.toLowerCase().includes(query);
        if (!row.hidden) matches++;
      }
      count.textContent = matches ? `${matches} of ${rows.length}` : 'No matching components';
    }
    input.addEventListener('input', filter);
    sort.addEventListener('change', () => {
      const value = (row) => Number(row.dataset[sort.value]) || 0;
      body.replaceChildren(...(sort.value ? [...rows].sort((a, b) => value(b) - value(a)) : rows));
    });
    filter();
  }

  // Print the selected case, including hidden subsections, then restore the reader's view.
  let closed = [];
  window.addEventListener('beforeprint', () => {
    closed = [...document.querySelectorAll('details:not([open])')];
    closed.forEach((d) => { d.open = true; });
  });
  window.addEventListener('afterprint', () => closed.forEach((d) => { d.open = false; }));
  document.querySelector('[data-print]').addEventListener('click', () => window.print());
  document.documentElement.classList.add('interactive');
}
