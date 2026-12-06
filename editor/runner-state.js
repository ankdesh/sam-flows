import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { api } from './api.js'
import { stepLabels } from './graph-model.js'

const RUN_POLL_INTERVAL_MS = 650

const STATUS_PRIORITY = {
  active: 6,
  failed: 5,
  interrupted: 4,
  ready: 3,
  queued: 3,
  succeeded: 2,
  cancelled: 1,
}

export const isTerminalRunStatus = status => !['queued', 'running'].includes(status)

/** Aggregate per-step runner statuses and execution counts for canvas indicators. */
export function summarizeExecutions(executions = []) {
  const stepStatuses = {}
  const stepExecutionCounts = {}
  for (const item of executions) {
    stepExecutionCounts[item.stepId] = (stepExecutionCounts[item.stepId] ?? 0) + 1
    const prev = stepStatuses[item.stepId]
    if ((STATUS_PRIORITY[item.status] ?? 0) > (STATUS_PRIORITY[prev] ?? 0)) {
      stepStatuses[item.stepId] = item.status
    }
  }
  return { stepStatuses, stepExecutionCounts }
}

/** Shared resolution and run state synchronized between the floating canvas panel and Resolve & run tab. */
export function useWorkflowRunner({ saved, pending, canSave, flush, save, errors, install, onNotify }) {
  const [values, setValuesState] = useState({})
  const [context, setContextState] = useState({})
  const [inputs, setInputsState] = useState({})
  const [result, setResult] = useState(null)
  const [runNames, setRunNames] = useState(() => new Map())
  const [executionId, setExecutionId] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState('')
  const lastStatusRef = useRef('')
  const valuesRef = useRef(values)
  const contextRef = useRef(context)
  const inputsRef = useRef(inputs)

  const setValues = useCallback(updater => {
    setValuesState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater
      valuesRef.current = next
      return next
    })
  }, [])
  const setContext = useCallback(updater => {
    setContextState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater
      contextRef.current = next
      return next
    })
  }, [])
  const setInputs = useCallback(updater => {
    setInputsState(previous => {
      const next = typeof updater === 'function' ? updater(previous) : updater
      inputsRef.current = next
      return next
    })
  }, [])

  const savedKey = saved?.key ?? ''
  useEffect(() => {
    valuesRef.current = {}
    contextRef.current = {}
    inputsRef.current = {}
    setValuesState({})
    setContextState({})
    setInputsState({})
    setResult(null)
    setRunNames(new Map())
    setExecutionId('')
    setBusy(false)
    setFailure('')
    lastStatusRef.current = ''
  }, [savedKey])

  const currentRun = result?.run ?? null
  const runId = currentRun?.id
  const runStatus = currentRun?.status

  useEffect(() => {
    if (!currentRun) {
      lastStatusRef.current = ''
      return
    }
    const previous = lastStatusRef.current
    if (previous && previous !== currentRun.status && isTerminalRunStatus(currentRun.status)) {
      onNotify?.(`Workflow run ${currentRun.status}.`, 'run')
    }
    lastStatusRef.current = currentRun.status
  }, [currentRun?.id, currentRun?.status, onNotify])

  useEffect(() => {
    if (!runId || isTerminalRunStatus(runStatus)) return
    let active = true
    const refresh = async () => {
      try {
        const latest = await api.status(runId)
        if (active) setResult(latest)
      } catch (error) {
        if (active) setFailure(error.message)
      }
    }
    const timer = window.setInterval(refresh, RUN_POLL_INTERVAL_MS)
    void refresh()
    return () => { active = false; window.clearInterval(timer) }
  }, [runId, runStatus])

  const { stepStatuses, stepExecutionCounts } = useMemo(
    () => summarizeExecutions(currentRun?.executions),
    [currentRun?.executions],
  )

  const hasRunErrors = Object.keys(errors.values).some(key => key.startsWith('run/'))
  const needsSave = Boolean(pending || saved?.dirty || !saved?.savedRevision)
  const canInvoke = Boolean(saved) && !busy && !hasRunErrors && (!needsSave || canSave)

  const invoke = useCallback(async (overrideInputs) => {
    if (!saved || busy || hasRunErrors) return null
    setBusy(true)
    setFailure('')
    try {
      let snapshot
      if (pending || saved.dirty || !saved.savedRevision) {
        if (!canSave) {
          setFailure('Resolve workflow review issues before continuing.')
          return null
        }
        snapshot = await save()
      } else {
        snapshot = await flush()
      }
      if (!snapshot || !snapshot.savedRevision) return null
      if (snapshot.workflow.kind === 'template') {
        const resolved = await api.resolve(snapshot.key, snapshot.savedRevision, valuesRef.current, contextRef.current)
        install(resolved, true)
        return resolved
      }
      const nextInputs = overrideInputs ?? inputsRef.current
      if (overrideInputs !== undefined) setInputs(nextInputs)
      const run = await api.run(snapshot.key, snapshot.savedRevision, nextInputs)
      setRunNames(stepLabels(run.workflow, snapshot.layout))
      setResult({ run, events: [] })
      setExecutionId('')
      return run
    } catch (error) {
      setFailure(error.message)
      return null
    } finally {
      setBusy(false)
    }
  }, [saved, busy, hasRunErrors, pending, canSave, save, flush, setInputs, install])

  const cancel = useCallback(async () => {
    if (!runId) return
    try {
      await api.cancel(runId)
    } catch (error) {
      setFailure(error.message)
    }
  }, [runId])

  return {
    values,
    setValues,
    context,
    setContext,
    inputs,
    setInputs,
    result,
    currentRun,
    runNames,
    executionId,
    setExecutionId,
    busy,
    failure,
    hasRunErrors,
    needsSave,
    canInvoke,
    stepStatuses,
    stepExecutionCounts,
    invoke,
    cancel,
  }
}
