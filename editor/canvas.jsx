import React, { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react'
import { BaseEdge, ConnectionLineType, Controls, Handle, MarkerType, Position, ReactFlow } from '@xyflow/react'
import { ExecutionPanel } from './ExecutionPanel.jsx'
import { backEdges, edgeId, edgeKey, humanize, stepAt, stepKey, stepLabel } from './graph-model.js'
import { stepSize, transitionRoute } from './routing.js'
import { StepPopup } from './StepPopup.jsx'

const CanvasStepContext = createContext(null)

const STEP_STATUS_LABELS = {
  ready: 'Queued',
  queued: 'Queued',
  active: 'Running…',
  succeeded: 'Success',
  failed: 'Failed',
  interrupted: 'Interrupted',
  cancelled: 'Cancelled',
  added: 'Added',
  changed: 'Edited',
  removed: 'Removed',
}

/** Collect compact secondary metadata lines for a step card's appendix footer strip. */
function stepAppendixItems(draft, step, name) {
  const items = []
  if (draft.workflow.entry === step.id) items.push('Entry step')
  if (step.join) items.push(`Join: ${step.join.required.length} inputs`)
  for (const [key, value] of Object.entries(step.hyperparameters ?? {})) {
    if (key === 'limit' && value !== undefined && value !== '') {
      items.push('Limit ' + Number(value).toLocaleString())
    } else if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
      items.push(`${key}: ${String(value)}`)
    }
  }
  const seenFanOuts = new Set()
  for (const route of step.transitions ?? []) {
    if (route.each !== undefined) {
      const text = `each: ${route.each || '/'}`
      if (!seenFanOuts.has(text)) {
        seenFanOuts.add(text)
        items.push(text)
      }
    }
  }
  if (!items.length) {
    items.push(name !== humanize(step.operation) ? humanize(step.operation) : step.operation)
  }
  return items
}

function StepNode({ id, data, selected }) {
  const ctx = useContext(CanvasStepContext)
  const badge = data.diff ? STEP_STATUS_LABELS[data.diff] : data.runStatus ? STEP_STATUS_LABELS[data.runStatus] : ''
  const badgeKind = data.diff || data.runStatus
  const classes = [
    'step-node',
    selected && 'selected',
    data.diff && `step-node--${data.diff}`,
    data.runStatus && `step-node--run-${data.runStatus}`,
  ].filter(Boolean).join(' ')
  return <div className={classes}>
    <Handle type="target" position={Position.Left} className="input-handle" />
    <div className="step-node__body">
      <div className="step-node__head">
        <div className="node-runtime"><span className="node-symbol">{data.symbol}</span>{data.runtime}</div>
        {badge && <span className={`node-status-badge node-status-badge--${badgeKind}`}>
          <span className="node-status-dot" aria-hidden="true" />
          {badge}
        </span>}
      </div>
      <strong className="step-node__title" title={data.title}>{data.title}</strong>
    </div>
    {data.appendix?.length > 0 && <div className="step-node__appendix" title={data.appendix.join(' · ')}>
      {data.appendix.map((item, idx) => <span key={idx} className="step-node__meta-item">{item}</span>)}
    </div>}
    <Handle type="source" position={Position.Right} className="output-handle" />
    {ctx && data.popupOpen && <StepPopup
      stepId={id}
      isVisible={data.popupOpen}
      draft={ctx.draft}
      catalog={ctx.catalog}
      change={ctx.change}
      errors={ctx.errors}
      runStatus={data.runStatus}
      executionCount={data.executionCount}
      onClose={ctx.onClosePopup}
      onInspectDetails={ctx.onInspectDetails}
    />}
  </div>
}

function OrthogonalTransition({ id, selected, sourceX, sourceY, targetX, targetY, data, markerEnd }) {
  const route = transitionRoute({ x: sourceX, y: sourceY }, { x: targetX, y: targetY }, data.geometry, {
    index: data.parallelIndex, count: data.parallelCount, loop: data.loop, returnLane: data.returnLane,
  })
  const className = ['transition-path', selected && 'selected', data.problem && 'invalid', data.loop && 'back-edge'].filter(Boolean).join(' ')
  return <g>
    <BaseEdge id={id} path={route.path} markerEnd={markerEnd} className={className} interactionWidth={16} />
    {(data.label || data.problem) && <text x={route.label.x} y={route.label.y} className="edge-label" textAnchor="middle">
      {data.problem ? 'Needs input' : data.label}
    </text>}
  </g>
}

const nodeTypes = { step: StepNode }
const edgeTypes = { transition: OrthogonalTransition }
const runtimes = { node: 'Node.js', native: 'Native', python: 'Python' }
const symbols = { node: '◇', native: '▥', python: '{}' }

export function ContextMenu({ menu, items, close, select }) {
  const ref = useRef(null)
  useEffect(() => {
    const previous = document.activeElement
    ref.current?.querySelector('button:not(:disabled)')?.focus()
    return () => { if (previous instanceof HTMLElement && document.contains(previous)) previous.focus() }
  }, [])
  return <div className="context-menu" ref={ref} style={{ left: menu.x, top: menu.y }} role="menu" aria-label="Edit actions"
    onKeyDown={event => {
      if (event.key === 'Escape') { event.stopPropagation(); close(); return }
      const buttons = [...ref.current.querySelectorAll('button:not(:disabled)')]
      const index = buttons.indexOf(document.activeElement)
      const next = { ArrowDown: (index + 1) % buttons.length, ArrowUp: (index + buttons.length - 1) % buttons.length,
        Home: 0, End: buttons.length - 1 }[event.key]
      if (next !== undefined) { event.preventDefault(); buttons[next]?.focus() }
    }}>
    {items.map(item => <button key={item.label} role="menuitem" disabled={item.disabled}
      onClick={() => { close(); select(item) }}>{item.label}</button>)}
  </div>
}

export default function Canvas({ draft, saved, catalog, diagnostics, selected, select, selection, setSelection, onConnect,
  onReconnect, onPlace, onMove, change, errors, fitRequest, focusRequest, keyboard, menu, setMenu, menuItems, snap, theme,
  stepStatuses = {}, stepExecutionCounts = {}, proposalDiff = {}, popupStepId, onOpenPopup, onClosePopup, onInspectDetails,
  runner, onInspectRun, onFocusDiagnostic }) {
  const surface = useRef(null)
  const [instance, setInstance] = useState(null)
  const [moving, setMoving] = useState({})
  const [measured, setMeasured] = useState({})
  const edgeIssues = useMemo(() => new Set(diagnostics.map(item => item.target)), [diagnostics])
  const loops = useMemo(() => backEdges(draft.workflow), [draft.workflow])
  const wireColor = theme?.wireColor ?? '#27759c'
  const problemWireColor = theme?.problemWireColor ?? '#a34825'
  const positionFor = id => Object.hasOwn(moving, id) ? moving[id] : draft.layout[id] ?? { x: 0, y: 0 }
  const geometry = draft.workflow.workflow.map(step => ({ ...positionFor(step.id), ...stepSize }))
  const returnSources = new Map(draft.workflow.workflow.filter(step => step.transitions?.some(route =>
    positionFor(route.to).x <= positionFor(step.id).x + stepSize.width)).map((step, index) => [step.id, index]))
  const edges = draft.workflow.workflow.flatMap(step => (step.transitions ?? []).map((route, index, routes) => {
    const id = edgeId(step.id, index)
    const siblings = routes.flatMap((candidate, ordinal) => candidate.to === route.to ? [ordinal] : [])
    const problem = edgeIssues.has(id) || edgeIssues.has(route.to)
    const returnLane = positionFor(route.to).x <= positionFor(step.id).x + stepSize.width ? returnSources.get(step.id) : 0
    return { id, source: step.id, target: route.to, type: 'transition', selected: selected?.kind === 'edge' && selected.id === id,
      ariaLabel: `Transition ${stepLabel(draft, step.id)} to ${stepLabel(draft, route.to)}, route ${index + 1}${problem ? ', needs input' : ''}`,
      markerEnd: { type: MarkerType.ArrowClosed, width: 15, height: 15, color: problem ? problemWireColor : wireColor },
      data: { geometry, problem, returnLane, loop: loops.has(id), parallelIndex: siblings.indexOf(index), parallelCount: siblings.length,
        label: loops.has(id) ? 'Loop' : route.each !== undefined ? 'Fan-out' : route.otherwise ? 'Otherwise' :
          route.when ? String(route.when.equals) : route.joinKey ? 'Join' : '' } }
  })).filter(edge => stepAt(draft, edge.target))
  const nodes = draft.workflow.workflow.map(step => {
    const operation = catalog.operations.find(item => item.id === step.operation)
    const runtime = catalog.executors.find(item => item.id === operation?.executor)?.runtime
    const name = stepLabel(draft, step.id)
    return { id: step.id, type: 'step', position: positionFor(step.id), style: stepSize,
      ...(measured[step.id] ? { measured: measured[step.id] } : {}),
      selected: selection.has(step.id),
      ariaLabel: name,
      data: { title: name, runtime: runtimes[runtime] ?? 'Operation',
        symbol: symbols[runtime] ?? '◇',
        runStatus: stepStatuses[step.id],
        executionCount: stepExecutionCounts[step.id] ?? 0,
        diff: proposalDiff[step.id],
        popupOpen: popupStepId === step.id,
        appendix: stepAppendixItems(draft, step, name) } }
  })
  const stepContextValue = useMemo(() => ({
    draft,
    catalog,
    change,
    errors,
    onClosePopup,
    onInspectDetails,
  }), [draft, catalog, change, errors, onClosePopup, onInspectDetails])
  // Fit only on initial open and when requested by the operator.
  useEffect(() => {
    if (!instance) return
    setMoving({})
    const frame = requestAnimationFrame(() => instance.fitView({ padding: 0.19, maxZoom: 1.08 }))
    return () => cancelAnimationFrame(frame)
  }, [fitRequest, instance])
  useEffect(() => {
    if (!instance || !focusRequest?.id) return
    const frame = requestAnimationFrame(() => instance.fitView({ nodes: [{ id: focusRequest.id }], padding: 0.5, maxZoom: 1.15, duration: 220 }))
    return () => cancelAnimationFrame(frame)
  }, [focusRequest, instance])
  const screenPoint = event => 'changedTouches' in event ? event.changedTouches[0] : event
  const openMenu = (event, target) => {
    event.preventDefault()
    event.stopPropagation()
    const bounds = surface.current.getBoundingClientRect()
    const point = screenPoint(event)
    const valid = Number.isFinite(point.clientX) && (point.clientX || point.clientY)
    const x = valid ? point.clientX : bounds.left + 30
    const y = valid ? point.clientY : bounds.top + 45
    if (target) select(target, target.kind === 'step' && selection.has(target.id))
    const items = menuItems(target)
    setMenu({ target, x: Math.max(5, Math.min(bounds.width - 190, x - bounds.left)),
      y: Math.max(5, Math.min(bounds.height - items.length * 35 - 12, y - bounds.top)),
      anchor: { x, y },
      position: instance?.screenToFlowPosition({ x, y }) ?? { x: 35, y: 40 } })
  }
  return <CanvasStepContext.Provider value={stepContextValue}>
    <section className="canvas-wrap" aria-label="Workflow canvas" ref={surface}
      onKeyDown={event => {
        if (event.target.closest('input, textarea, select, [role=menu]')) return
        if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
          const focused = event.target.closest('.react-flow__node[data-id], .react-flow__edge[data-id]')
          const target = focused ? (focused.classList.contains('react-flow__node') ?
            stepKey(focused.dataset.id) : edgeKey(focused.dataset.id)) : selected
          openMenu(event, target)
        } else keyboard(event)
      }}>
      <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onInit={setInstance}
        connectionLineType={ConnectionLineType.Step} connectionLineStyle={{ stroke: wireColor, strokeWidth: 2 }}
        minZoom={0.18} maxZoom={2.5} snapToGrid={snap} snapGrid={[16, 16]} edgesReconnectable
        deleteKeyCode={null} multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
        onNodesChange={changes => {
          const positions = changes.filter(change => change.type === 'position' && change.position)
          const dimensions = changes.filter(change => change.type === 'dimensions' && change.dimensions)
          const changesToSelection = changes.filter(change => change.type === 'select')
          if (dimensions.length) setMeasured(previous => ({
            ...previous, ...Object.fromEntries(dimensions.map(change => [change.id, change.dimensions])),
          }))
          if (positions.length) setMoving(previous => ({
            ...previous, ...Object.fromEntries(positions.map(change => [change.id, change.position])),
          }))
          if (positions.length && positions.every(change => change.dragging === undefined)) {
            onMove(Object.fromEntries(positions.map(change => [change.id, change.position])))
            setMoving({})
          }
          if (changesToSelection.length) setSelection(previous => {
            const next = new Set(previous)
            for (const change of changesToSelection) if (change.selected) next.add(change.id); else next.delete(change.id)
            return next
          })
        }}
        onNodeDragStop={(_, node, nodes) => {
          const moved = nodes.length ? nodes : [node]
          onMove(Object.fromEntries(moved.map(item => [item.id, item.position])))
          setMoving({})
        }}
        onNodeClick={(event, node) => {
          setMenu(null)
          const multi = event.shiftKey || event.metaKey || event.ctrlKey
          select(stepKey(node.id), multi)
          if (multi) onClosePopup?.()
          else onOpenPopup?.(node.id)
        }}
        onEdgeClick={(_, edge) => { setMenu(null); onClosePopup?.(); select(edgeKey(edge.id)) }}
        onPaneClick={() => { setMenu(null); onClosePopup?.(); select(null) }}
        onPaneContextMenu={event => { onClosePopup?.(); openMenu(event, null) }}
        onNodeContextMenu={(event, node) => { onClosePopup?.(); openMenu(event, stepKey(node.id)) }}
        onEdgeContextMenu={(event, edge) => { onClosePopup?.(); openMenu(event, edgeKey(edge.id)) }}
        onConnect={connection => onConnect(connection.source, connection.target)}
        onConnectEnd={(event, connection) => {
          if (!connection.isValid && !connection.toNode && connection.fromNode && connection.fromHandle?.type === 'source') {
            const point = screenPoint(event)
            const anchor = { x: point.clientX, y: point.clientY }
            onPlace(connection.fromNode.id, instance.screenToFlowPosition(anchor), anchor)
          }
        }}
        onReconnect={(edge, connection) => onReconnect(edge.id, connection.source, connection.target)}
      >
        <Controls position="bottom-left" showInteractive={false} showFitView={false} />
        {runner && <ExecutionPanel
          saved={saved}
          catalog={catalog}
          diagnostics={diagnostics}
          runner={runner}
          errors={errors}
          onInspectRun={onInspectRun}
          onFocusDiagnostic={onFocusDiagnostic}
        />}
      </ReactFlow>
      {!nodes.length && <button className="empty-canvas primary" onClick={() => onPlace(null, { x: 55, y: 55 })}>Add first step</button>}
      {menu && <ContextMenu menu={menu} items={menuItems(menu.target, menu.position, menu.anchor)} close={() => setMenu(null)} select={item => item.run()} />}
    </section>
  </CanvasStepContext.Provider>
}
