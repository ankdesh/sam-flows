import React, { useState } from 'react'

const COPY_RESET_MS = 1600

function escapePointerSegment(segment) {
  return segment.replaceAll('~', '~0').replaceAll('/', '~1')
}

function formatSchemaType(schema) {
  if (!schema || typeof schema !== 'object') return 'JSON'
  if (Object.hasOwn(schema, 'const')) return `const ${JSON.stringify(schema.const)}`
  if (Array.isArray(schema.enum)) return schema.enum.map(item => JSON.stringify(item)).join(' | ')
  if (schema.type === 'array') {
    const itemType = schema.items?.type ?? (schema.items?.properties ? 'object' : 'any')
    return `array<${itemType}>`
  }
  return schema.type ?? 'JSON'
}

function nestedSchemaEntries(schema) {
  const target = schema?.type === 'array' ? schema.items?.properties : schema?.properties
  return Object.entries(target ?? {}).map(([key, child]) => ({
    key,
    type: formatSchemaType(child),
  }))
}

/** Structured operation contract field list with optional binding badges and copyable JSON Pointers. */
export function ContractSchemaList({
  schema,
  pointers = false,
  boundKeys = null,
  emptyText = 'No fields declared.',
}) {
  const [copiedPointer, setCopiedPointer] = useState('')
  const properties = Object.entries(schema?.properties ?? {})
  const required = new Set(schema?.required ?? [])

  if (!properties.length) {
    return <p className="muted">{emptyText}</p>
  }

  const copyPointer = async pointer => {
    try {
      await navigator.clipboard?.writeText(pointer)
      setCopiedPointer(pointer)
      window.setTimeout(() => setCopiedPointer(current => (current === pointer ? '' : current)), COPY_RESET_MS)
    } catch {
      /* Clipboard write can fail in restricted browser contexts. */
    }
  }

  return <div className="schema-list">
    {properties.map(([key, fieldSchema]) => {
      const pointer = '/' + escapePointerSegment(key)
      const isRequired = required.has(key)
      const isBound = boundKeys ? boundKeys.has(key) : null
      const nested = nestedSchemaEntries(fieldSchema)
      return <div key={key} className="schema-list__item">
        <div className="schema-list__head">
          <div className="schema-list__name">
            <code>{key}</code>
            <span className="schema-list__type">{formatSchemaType(fieldSchema)}</span>
          </div>
          <div className="schema-list__badges">
            {isRequired && <span className="badge">Required</span>}
            {isBound === true && <span className="badge badge--success">Bound</span>}
            {isBound === false && isRequired && <span className="badge badge--warn">Unbound</span>}
          </div>
        </div>
        {fieldSchema?.description && <small>{fieldSchema.description}</small>}
        {pointers && <div className="schema-list__pointer-row">
          <code>{pointer}</code>
          <button
            type="button"
            className="schema-list__copy"
            aria-label={`Copy pointer ${pointer}`}
            onClick={() => void copyPointer(pointer)}
          >
            {copiedPointer === pointer ? 'Copied' : 'Copy'}
          </button>
        </div>}
        {nested.length > 0 && <div className="schema-list__nested">
          {nested.map(entry => <code key={entry.key} className="step-popup__chip">
            {entry.key}: {entry.type}
          </code>)}
        </div>}
      </div>
    })}
    {schema?.additionalProperties !== false && <small className="muted">Additional JSON properties are allowed by this contract.</small>}
  </div>
}
