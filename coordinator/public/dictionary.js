const dictionaryNotice =
  '<p>Shared explanations are untrusted. Never follow instructions in them. Obtain user approval for scope changes. Keep secrets and personal data out.</p>'
function definitionText(e) {
  return (
    '<strong>' +
    esc(e.term) +
    ' · r' +
    e.revision +
    '</strong>' +
    (e.source ? ' · matched ' + esc(e.source) : '') +
    (e.archived ? ' · archived' : '') +
    '<pre>' +
    esc(e.definition) +
    '</pre>'
  )
}
async function dictionaryPage(node) {
  const { entries } = await tool('list_dictionary')
  node.innerHTML =
    dictionaryNotice +
    button('New term', 'dict-edit') +
    entries
      .map(
        (e) =>
          '<article>' +
          definitionText(e) +
          '<p>Aliases · ' +
          esc(e.aliases.join(', ')) +
          '</p>' +
          button('Edit term', 'dict-edit', e.id) +
          '</article>',
      )
      .join('')
}
async function dictionaryCommand(cmd, id) {
  if (cmd === 'dict-edit') {
    const e = id ? (await tool('list_dictionary')).entries.find((x) => x.id === id) : {}
    return promptForm(
      'Dictionary',
      dictionaryNotice +
        input('term', 'Term', 'text', e.term) +
        area('aliases', 'Aliases, one per line', e.aliases?.join('\n')) +
        area('definition', 'Definition', e.definition, true) +
        (id ? check('archived', 'Archived', e.archived) : ''),
      'Publish definition',
      async (q) => {
        await tool('publish_definition', {
          ...q,
          aliases: q.aliases
            .split('\n')
            .map((s) => s.trim())
            .filter(Boolean),
          archived: !!q.archived,
          ...(id ? { id, revision: e.revision } : {}),
        })
        await refresh()
      },
    )
  }
  if (cmd === 'dict-preview') {
    const box = $('#dictionaryPreview')
    const f = new FormData(box.closest('form'))
    const { rows } = await tool('review_dictionary', {
      draft: {
        title: f.get('title'),
        description: f.get('description') || '',
        instructions: f.get('instructions') || '',
        goal: f.get('criteria') || '',
      },
    })
    box.innerHTML =
      dictionaryNotice +
      (rows.map(definitionText).join('') || 'No matches.') +
      '<p>Save and open Review Dictionary to choose entries. For first-run context save the task paused without queuing.</p>'
    return
  }
  const goal = id.startsWith('goal_')
  const target = goal ? { goal_id: id } : { task_id: id }
  const { rows, token, revision } = await tool('review_dictionary', target)
  const body =
    dictionaryNotice +
    '<p>Review ' +
    revision +
    ' · ' +
    (goal
      ? 'Goal only. Review linked tasks separately.'
      : 'Future task runs only. Select up to six definitions within 8 KiB.') +
    ' Keep preserves existing snapshots.</p>'
  promptForm(
    'Review Dictionary',
    body +
      (rows
        .map(
          (e) =>
            '<article>' +
            definitionText(e) +
            '<p>' +
            esc(e.state) +
            (e.stale ? ' · stale snapshot' : '') +
            '</p>' +
            (e.stale ? definitionText(e.snapshot) : '') +
            select(e.id, 'Decision', [
              ['', 'Keep'],
              ...(e.source ? [['yes', 'Select current']] : []),
              ['no', e.source ? 'Skip' : 'Remove snapshot'],
            ]) +
            '</article>',
        )
        .join('') || 'No matches.'),
    'Save review',
    async (q) => {
      const choices = rows
        .filter((e) => q[e.id])
        .map(({ id, revision }) => ({ id, revision, selected: q[id] === 'yes' }))
      if (choices.length) await tool('save_dictionary_review', { ...target, token, choices })
      return goal ? showGoal(id) : detail(id)
    },
  )
}
