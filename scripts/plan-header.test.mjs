import { strict as assert } from 'node:assert'
import { describe, test } from 'node:test'

import { DEFAULT_EFFORT, EFFORT_LEVELS, MODELS, readPlanHeader, splitFrontMatter } from './plan-header.mjs'

const PLAN = `# Settings content lines up on one edge

## Goal

The settings column gets a deliberate two-level alignment system.
`

describe('splitFrontMatter', () => {
  test('takes the fields off the top and leaves the plan body untouched', () => {
    const split = splitFrontMatter(`---\neffort: high\n---\n\n${PLAN}`)
    assert.deepEqual(split.fields, { effort: 'high' })
    assert.equal(split.body, `\n${PLAN}`)
    assert.equal(split.problem, null)
  })

  test('leaves a plan with no front matter exactly as it found it', () => {
    const split = splitFrontMatter(PLAN)
    assert.deepEqual(split.fields, {})
    assert.equal(split.body, PLAN)
  })

  test('keeps CRLF bodies byte for byte', () => {
    // The prompt is composed from this and handed to a headless session; rewriting the line
    // endings of every plan on a Windows checkout would show up in nothing but the diff noise.
    const split = splitFrontMatter('---\r\neffort: low\r\n---\r\n# Title\r\n\r\nBody\r\n')
    assert.deepEqual(split.fields, { effort: 'low' })
    assert.equal(split.body, '# Title\r\n\r\nBody\r\n')
  })

  test('reads a value with a colon in it, and strips quotes', () => {
    const split = splitFrontMatter('---\nticket: "ABC-142: the thing"\n---\nbody\n')
    assert.deepEqual(split.fields, { ticket: 'ABC-142: the thing' })
  })

  test('drops a trailing comment, so the template can carry its own rubric', () => {
    const split = splitFrontMatter('---\neffort: high   # low | medium | high | xhigh | max\n---\nbody\n')
    assert.deepEqual(split.fields, { effort: 'high' })
  })

  test('keeps a # that is part of the value rather than a comment', () => {
    const split = splitFrontMatter('---\nticket: ABC-1#2\n---\nbody\n')
    assert.deepEqual(split.fields, { ticket: 'ABC-1#2' })
  })

  test('keeps a commented-out value as empty rather than guessing', () => {
    const split = splitFrontMatter('---\neffort: # not decided yet\n---\nbody\n')
    assert.deepEqual(split.fields, { effort: '' })
  })

  test('ignores blank lines and comments between fields', () => {
    const split = splitFrontMatter('---\n# why high\n\neffort: high\n---\nbody\n')
    assert.deepEqual(split.fields, { effort: 'high' })
  })

  test('closes only on a --- of its own, not on one inside a value', () => {
    const split = splitFrontMatter('---\nticket: ABC-1 --- part 2\neffort: low\n---\nbody\n')
    assert.deepEqual(split.fields, { ticket: 'ABC-1 --- part 2', effort: 'low' })
    assert.equal(split.body, 'body\n')
  })

  test('reads empty front matter as no fields rather than as unclosed', () => {
    const split = splitFrontMatter('---\n---\nbody\n')
    assert.deepEqual(split.fields, {})
    assert.equal(split.problem, null)
    assert.equal(split.body, 'body\n')
  })

  test('refuses front matter that is opened and never closed', () => {
    const split = splitFrontMatter('---\neffort: high\n\n# Title\n')
    assert.match(split.problem, /never closed/)
  })

  test('refuses a line that is not a field', () => {
    const split = splitFrontMatter('---\neffort high\n---\nbody\n')
    assert.match(split.problem, /could not read/)
    assert.match(split.problem, /effort high/)
  })

  test('survives a byte-order mark, which is how PowerShell writes a file', () => {
    const split = splitFrontMatter('﻿---\neffort: max\n---\nbody\n')
    assert.deepEqual(split.fields, { effort: 'max' })
    assert.equal(split.body, 'body\n')
  })
})

describe('readPlanHeader', () => {
  test('reads the level the plan asked for', () => {
    const header = readPlanHeader(`---\neffort: medium\n---\n${PLAN}`)
    assert.equal(header.effort, 'medium')
    assert.equal(header.declared, true)
    assert.equal(header.problem, null)
  })

  test('accepts every level the CLI accepts', () => {
    for (const level of EFFORT_LEVELS) {
      assert.equal(readPlanHeader(`---\neffort: ${level}\n---\nbody\n`).effort, level)
    }
    assert.deepEqual(EFFORT_LEVELS, ['low', 'medium', 'high', 'xhigh', 'max'])
  })

  test('is forgiving about case and stray space, strict about spelling', () => {
    assert.equal(readPlanHeader('---\neffort:  High \n---\nbody\n').effort, 'high')
  })

  test('falls back to the default when a plan declares nothing', () => {
    // Every plan file written before this existed is in exactly this state, so the fallback
    // is the behaviour of the whole standing queue - not an edge case.
    const header = readPlanHeader(PLAN)
    assert.equal(header.effort, DEFAULT_EFFORT)
    assert.equal(header.declared, false)
    assert.equal(header.problem, null)
  })

  test('a plan that declares nothing runs at medium', () => {
    // Calibrated for Opus 5.5, whose `medium` beats Opus 5's `high` on coding work.
    assert.equal(DEFAULT_EFFORT, 'medium')
  })

  test('falls back when front matter is present but says nothing about effort', () => {
    const header = readPlanHeader('---\nticket: ABC-142\n---\nbody\n')
    assert.equal(header.effort, DEFAULT_EFFORT)
    assert.equal(header.declared, false)
  })

  test('refuses a level the CLI does not have, rather than letting it be ignored', () => {
    // `claude --effort hgih` is a warning, not an error: it runs the session at the default
    // and says so in a line nobody reads. A typo must cost the plan, not three hours of the
    // wrong effort.
    const header = readPlanHeader('---\neffort: hgih\n---\nbody\n')
    assert.equal(header.effort, null)
    assert.match(header.problem, /unknown effort 'hgih'/)
    assert.match(header.problem, /low, medium, high, xhigh, max/)
  })

  test('refuses an empty declaration', () => {
    assert.match(readPlanHeader('---\neffort:\n---\nbody\n').problem, /unknown effort/)
  })

  test('carries the body through, so the caller never re-reads the file', () => {
    assert.equal(readPlanHeader(`---\neffort: low\n---\n${PLAN}`).body, PLAN)
  })
})

describe('readPlanHeader: model', () => {
  test('reads the model the plan asked for, beside its effort', () => {
    const header = readPlanHeader('---\neffort: high\nmodel: sonnet\n---\nbody\n')
    assert.equal(header.model, 'sonnet')
    assert.equal(header.effort, 'high')
    assert.equal(header.problem, null)
  })

  test('accepts every model alias the runner passes on', () => {
    for (const model of MODELS) {
      assert.equal(readPlanHeader(`---\nmodel: ${model}\n---\nbody\n`).model, model)
    }
    assert.deepEqual(MODELS, ['opus', 'sonnet', 'haiku', 'fable'])
  })

  test('accepts fable, the alias the CLI resolves to the latest Fable model', () => {
    const header = readPlanHeader(['---', 'effort: high', 'model: fable', '---', 'body', ''].join('\n'))
    assert.equal(header.model, 'fable')
    assert.equal(header.problem, null)
  })

  test('is forgiving about case and stray space', () => {
    assert.equal(readPlanHeader('---\nmodel:  Sonnet \n---\nbody\n').model, 'sonnet')
  })

  test('answers null when the plan names no model, so the runner keeps its -Model', () => {
    assert.equal(readPlanHeader('---\neffort: low\n---\nbody\n').model, null)
    assert.equal(readPlanHeader(PLAN).model, null)
  })

  test('refuses a model it does not know, rather than letting the CLI guess', () => {
    const header = readPlanHeader('---\neffort: high\nmodel: sonet\n---\nbody\n')
    assert.equal(header.model, null)
    assert.match(header.problem, /unknown model 'sonet'/)
    assert.match(header.problem, /opus, sonnet, haiku, fable/)
  })

  test('refuses an empty model declaration', () => {
    assert.match(readPlanHeader('---\nmodel:\n---\nbody\n').problem, /unknown model/)
  })
})
