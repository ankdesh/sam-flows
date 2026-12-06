const prefix = '/api/workflow-editor/v1'
const workflow = key => '/workflows/' + encodeURIComponent(key)
const assistant = key => '/assistant' + workflow(key)
const path = id => encodeURIComponent(id)

async function request(url, data, credential) {
  const options = { headers: {} }
  if (data !== undefined) {
    options.method = 'POST'
    options.headers['Content-Type'] = 'application/json'
    options.body = JSON.stringify(data)
  }
  if (credential) options.headers.Authorization = 'Bearer ' + credential
  const response = await fetch(prefix + url, options)
  const value = await response.json()
  if (!response.ok) throw Error(value.error?.message ?? 'The editor service could not complete the action.')
  return value
}

export const api = {
  list: () => request('/workflows'),
  catalog: () => request('/catalog'),
  operationDetails: (id, application) =>
    request('/catalog/operations/' + path(id) + (application ? '?application=' + encodeURIComponent(application) : '')),
  stepProgram: (key, stepId, param) =>
    request(workflow(key) + '/steps/' + path(stepId) + '/program?param=' + encodeURIComponent(param)),
  open: key => request(workflow(key)),
  create: (key, application) => request('/workflows', application ? { key, application } : { key }),
  update: (key, draft, version) => request(workflow(key) + '/draft', { draft, version }),
  save: (key, version) => request(workflow(key) + '/save', { version }),
  yaml: key => request(workflow(key) + '/yaml', {}),
  resolve: (key, revision, values, context) => request(workflow(key) + '/resolve', { revision, values, context }),
  run: (key, revision, inputs) => request(workflow(key) + '/run', { revision, inputs }),
  status: id => request('/runs/' + path(id)),
  cancel: id => request('/runs/' + path(id) + '/cancel', {}),
  proposals: key => request(workflow(key) + '/proposals'),
  decide: (key, id, accept) => request(workflow(key) + '/proposals/' + path(id), { accept }),
  grant: key => request(workflow(key) + '/assistant', {}),
  graphSchema: () => request('/assistant/operation-schema'),
  context: (key, token) => request(assistant(key) + '/context', undefined, token),
  preview: (key, token, data) => request(assistant(key) + '/preview', data, token),
  stage: (key, token, data) => request(assistant(key) + '/proposals', data, token),
}
