import React, { useEffect, useMemo, useRef, useState } from 'react'
import { BaseEdge, Controls, Handle, MarkerType, Position, ReactFlow } from '@xyflow/react'
import { backEdges, edgeId, edgeKey, humanize, stepAt, stepKey } from './graph-model.js'

function StepNode({ data, selected }) {
  return <div className={'step-node' + (selected ? ' selected' : '')}>
    <Handle type="target" position={Position.Left} className="input-handle" />
    <div className="node-runtime"><span className="node-symbol">{data.symbol}</span>{data.runtime}</div>
    <strong>{data.title}</strong>
    <div className="node-detail">{data.summary ?? data.id}</div>
    <Handle type="source" position={Position.Right} className="output-handle" />
  </div>
}

function SmoothTransition({ id, selected, source, target, sourceX, sourceY, targetX, targetY, data, markerEnd }) {
  const back = source === target || targetX <= sourceX
  const offset = back ? 64 + data.parallelIndex * 28 : (data.parallelIndex - (data.parallelCount - 1) / 2) * 50
  const length = Math.max(44, Math.abs(targetX - sourceX) * 0.4)
  const curve = back
    ? `M ${sourceX},${sourceY} C ${sourceX + 60},${sourceY - offset} ${targetX - 60},${targetY - offset} ${targetX},${targetY}`
    : `M ${sourceX},${sourceY} C ${sourceX + length},${sourceY + offset} ${targetX - length},${targetY + offset} ${targetX},${targetY}`
  const x = (sourceX + targetX) / 2
  const y = (sourceY + targetY) / 2 + (back ? -offset : offset) * 0.75
  const className = ['transition-path', selected && 'selected', data.problem && 'invalid', data.loop && 'back-edge'].filter(Boolean).join(' ')
  return <g>
    <BaseEdge id={id} path={curve} markerEnd={markerEnd} className={className} interactionWidth={16} />
    {(data.label || data.problem) && <text x={x} y={y - 6} className="edge-label" textAnchor="middle">
      {data.problem ? 'Needs input' : data.label}
    </text>}
  </g>
}

const nodeTypes = { step: StepNode }
const edgeTypes = { transition: SmoothTransition }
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

export default function Canvas({ draft, catalog, diagnostics, selected, select, selection, setSelection, onConnect,
  onReconnect, onPlace, onMove, fitRequest, keyboard, menu, setMenu, menuItems, snap }) {
  const surface = useRef(null)
  const [instance, setInstance] = useState(null)
  const [moving, setMoving] = useState({})
  const edgeIssues = useMemo(() => new Set(diagnostics.map(item => item.target)), [diagnostics])
  const loops = useMemo(() => backEdges(draft.workflow), [draft.workflow])
  const edges = draft.workflow.workflow.flatMap(step => (step.transitions ?? []).map((route, index, routes) => {
    const id = edgeId(step.id, index)
    const siblings = routes.flatMap((candidate, ordinal) => candidate.to === route.to ? [ordinal] : [])
    const problem = edgeIssues.has(id) || edgeIssues.has(route.to)
    return { id, source: step.id, target: route.to, type: 'transition', selected: selected?.kind === 'edge' && selected.id === id,
      ariaLabel: `Transition ${step.id} to ${route.to}, route ${index + 1}${problem ? ', needs input' : ''}`,
      markerEnd: { type: MarkerType.ArrowClosed, width: 17, height: 17, color: problem ? '#af572a' : '#688a7d' },
      data: { problem, loop: loops.has(id), parallelIndex: siblings.indexOf(index), parallelCount: siblings.length,
        label: route.each !== undefined ? 'Fan-out' : route.otherwise ? 'Otherwise' :
          route.when ? String(route.when.equals) : route.joinKey ? 'Join' : '' } }
  })).filter(edge => stepAt(draft, edge.target))
  const nodes = draft.workflow.workflow.map(step => {
    const operation = catalog.operations.find(item => item.id === step.operation)
    const runtime = catalog.executors.find(item => item.id === operation?.executor)?.runtime
    const position = Object.hasOwn(moving, step.id) ? moving[step.id] : draft.layout[step.id]
    return { id: step.id, type: 'step', position: position ?? { x: 0, y: 0 }, selected: selection.has(step.id),
      ariaLabel: humanize(step.operation) + ', step ' + step.id,
      data: { id: step.id, title: humanize(step.operation), runtime: runtimes[runtime] ?? 'Operation',
        symbol: symbols[runtime] ?? '◇',
        summary: draft.workflow.entry === step.id ? 'Entry step' : step.join ? 'Join ' + step.join.required.length + ' inputs' :
          step.hyperparameters?.limit !== undefined ? 'Limit ' + Number(step.hyperparameters.limit).toLocaleString() : undefined } }
  })
  // Fit only on initial open and when requested by the operator.
  useEffect(() => {
    if (!instance) return
    setMoving({})
    const frame = requestAnimationFrame(() => instance.fitView({ padding: 0.19, maxZoom: 1.08 }))
    return () => cancelAnimationFrame(frame)
  }, [fitRequest, instance])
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
  return <section className="canvas-wrap" aria-label="Workflow canvas" ref={surface}
    onKeyDown={event => {
      if (event.target.closest('input, textarea, select, [role=menu]')) return
      if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') openMenu(event, selected)
      else keyboard(event)
    }}>
    <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} edgeTypes={edgeTypes} onInit={setInstance}
      minZoom={0.18} maxZoom={2.5} snapToGrid={snap} snapGrid={[16, 16]} edgesReconnectable
      deleteKeyCode={null} multiSelectionKeyCode={['Shift', 'Meta', 'Control']}
      onNodesChange={changes => {
        const positions = changes.filter(change => change.type === 'position' && change.position)
        const changesToSelection = changes.filter(change => change.type === 'select')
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
      onNodeClick={(event, node) => { setMenu(null); select(stepKey(node.id), event.shiftKey || event.metaKey || event.ctrlKey) }}
      onEdgeClick={(_, edge) => { setMenu(null); select(edgeKey(edge.id)) }}
      onPaneClick={() => { setMenu(null); select(null) }}
      onPaneContextMenu={event => openMenu(event, null)}
      onNodeContextMenu={(event, node) => openMenu(event, stepKey(node.id))}
      onEdgeContextMenu={(event, edge) => openMenu(event, edgeKey(edge.id))}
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
    </ReactFlow>
    {!nodes.length && <button className="empty-canvas primary" onClick={() => onPlace(null, { x: 55, y: 55 })}>Add first step</button>}
    {menu && <ContextMenu menu={menu} items={menuItems(menu.target, menu.position, menu.anchor)} close={() => setMenu(null)} select={item => item.run()} />}
  </section>
}
