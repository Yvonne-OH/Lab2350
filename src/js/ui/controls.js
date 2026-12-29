/**
 * Lab2350 — discrete selector upgrade.
 *
 * Replaces each `<select class="select">` with a segmented button group while
 * keeping the original <select> in the DOM (hidden via `.select-proxy`) as the
 * value source. Existing `change` listeners, programmatic `.value = …` writes
 * and E2E `evaluate()` access keep working; the group mirrors the select and
 * re-dispatches `change` on click.
 *
 * Opt out with the `data-keep-select` attribute (used for long option lists
 * where a dropdown is the better control).
 */

const groups = new Map(); // select id -> { select, group }

function sync(select) {
  const rec = groups.get(select.id);
  if (!rec) return;
  const v = select.value;
  rec.group.querySelectorAll('.seg-btn').forEach(b => {
    const on = b.dataset.value === v;
    b.classList.toggle('active', on);
    b.setAttribute('aria-pressed', String(on));
  });
  rec.group.classList.toggle('is-disabled', select.disabled);
  rec.group.querySelectorAll('.seg-btn').forEach(b => { b.disabled = select.disabled || Array.from(select.options).some(o=>o.value===b.dataset.value && o.disabled); });
}

function buildGroup(select) {
  if (!select.id || groups.has(select.id)) return;

  const group = document.createElement('div');
  group.className = 'segmented full select-group';
  group.id = `${select.id}-group`;
  group.setAttribute('role', 'group');
  const fieldLabel = select.closest('.field-row')?.querySelector('label');
  group.setAttribute('aria-label', fieldLabel?.textContent?.trim() || select.id);

  for (const opt of select.options) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'seg-btn';
    b.dataset.value = opt.value;
    b.textContent = (opt.dataset.short || opt.text).trim();
    b.title = opt.text.trim();
    b.setAttribute('aria-pressed', 'false');
    b.addEventListener('click', () => {
      if (select.disabled || opt.disabled) return;
      if (select.value !== opt.value) {
        select.value = opt.value;
        select.dispatchEvent(new Event('change', { bubbles: true }));
      }
      sync(select);
    });
    group.appendChild(b);
  }

  select.insertAdjacentElement('afterend', group);
  select.classList.add('select-proxy');
  select.addEventListener('change', () => sync(select));
  groups.set(select.id, { select, group });
  sync(select);
}

/** Upgrade every eligible select in the document. */
export function initSelectGroups(root = document) {
  root.querySelectorAll('select.select:not([data-keep-select])').forEach(buildGroup);
}

/** Re-mirror a group after a programmatic `.value` write (no event dispatched). */
export function syncSelectGroup(id) {
  const select = typeof id === 'string' ? document.getElementById(id) : id;
  if (select) sync(select);
}
