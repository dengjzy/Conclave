import { describe, expect, it } from 'vitest'
import { renderInputText, renderParameters, validateProtectedInstruction } from './workflow-inputs'

const firmware = '{{inputs.firmware.uriOrPath}}'
const report = '{{inputs.report.uriOrPath}}'
const paths = new Map([
  ['firmware', '/build/fw image.bin'],
  ['report', 'artifact://检查/report']
])

describe('workflow input rendering', () => {
  function render(text: string) {
    const used = new Set<string>()
    const value = renderInputText(text, paths, used)
    return { value, names: [...used] }
  }

  it('renders a named file binding in an agent instruction', () => {
    const result = render('inspect ' + firmware)
    expect(result.value).toBe('inspect /build/fw image.bin')
    expect(result.names).toEqual(['firmware'])
  })

  it('keeps quoted paths with spaces inside the original quotes', () => {
    const result = render('"' + firmware + '"')
    expect(result.value).toBe('"/build/fw image.bin"')
    expect(result.names).toEqual(['firmware'])
  })

  it('records all bindings in order of use', () => {
    const result = render(report + ' ' + firmware)
    expect(result.value).toBe('artifact://检查/report /build/fw image.bin')
    expect(result.names).toEqual(['report','firmware'])
  })

  it('records repeated substitutions only once', () => {
    const result = render(report + ' ' + report)
    expect(result.value).toBe('artifact://检查/report artifact://检查/report')
    expect(result.names).toEqual(['report'])
  })

  it('keeps instructions without input tokens unchanged', () => {
    const result = render('检查更新')
    expect(result.value).toBe('检查更新')
    expect(result.names).toEqual([])
  })

  it('leaves other brace expressions intact', () => {
    const literal = '{{matter.stage}} {{inputs.firmware.title}}'
    const result = render(literal)
    expect(result.value).toBe(literal)
    expect(result.names).toEqual([])
  })

  it('uses artifact URI content literally without evaluating it as a second input', () => {
    const used = new Set<string>()
    const embedded = new Map([['firmware',report],['report','/private/notes']])
    expect(renderInputText(firmware,embedded,used)).toBe(report)
    expect([...used]).toEqual(['firmware'])
    expect(embedded.get('report')).toBe('/private/notes')
  })

  it('accepts camel-case and underscore names and leaves invalid names untouched', () => {
    const used = new Set<string>()
    const aliases = new Map([['fwImage','/fw'],['report_1','/report']])
    expect(renderInputText('{{inputs.fwImage.uriOrPath}}',aliases,used)).toBe('/fw')
    expect(renderInputText('{{inputs.report_1.uriOrPath}}',aliases,used)).toBe('/report')
    expect(renderInputText('{{inputs.bad-name.uriOrPath}}',aliases,used)).toBe('{{inputs.bad-name.uriOrPath}}')
    expect([...used]).toEqual(['fwImage','report_1'])
  })

  it('rejects an unknown name without claiming the preceding literal', () => {
    const used = new Set<string>()
    expect(() => renderInputText('send {{inputs.other.uriOrPath}}', paths, used)).toThrow()
    expect(used.size).toBe(0)
    expect(paths.has('other')).toBe(false)
  })

  it('expands deeply nested parameter values without changing the template', () => {
    const used = new Set<string>()
    const params = { files: [{ path: report }, { path: firmware }] }
    expect(renderParameters(params, paths, false, used)).toEqual({
      files: [{ path: paths.get('report') }, { path: paths.get('firmware') }]
    })
    expect([...used]).toEqual(['report', 'firmware'])
    expect(params.files[0]?.path).toBe(report)
  })

  it('keeps boolean, null and number parameters in their original types', () => {
    const used = new Set<string>()
    const params = { config: [true, false, null, 4] }
    expect(renderParameters(params, paths, true, used)).toEqual(params)
    expect([...used]).toEqual([])
    expect(params.config[3]).toBe(4)
  })

  it('allows literal selectors on protected operations', () => {
    const used = new Set<string>()
    const params = { action: 'publish', mode: 'dry-run', format: 'json', state: 'ready' }
    expect(renderParameters(params, paths, true, used)).toEqual(params)
    expect(used.size).toBe(0)
    expect(() => renderParameters({ mode: 'etc/config' }, paths, true, used)).toThrow()
  })

  it('requires exact artifact bindings for protected paths', () => {
    const used = new Set<string>()
    expect(renderParameters({ path: firmware }, paths, true, used)).toEqual({ path: paths.get('firmware') })
    expect([...used]).toEqual(['firmware'])
    expect(() => renderParameters({ path: firmware + '.old' }, paths, true, used)).toThrow()
  })

  it('checks opaque parameters even in nested arrays', () => {
    const used = new Set<string>()
    expect(() => renderParameters({ path: [firmware, 'latest'] }, paths, true, used)).toThrow()
    expect([...used]).toEqual(['firmware'])
    expect(renderParameters({ path: ['latest'] }, paths, false, used)).toEqual({ path: ['latest'] })
  })

  it('accepts prose around a protected input binding', () => {
    expect(() => validateProtectedInstruction('verify ' + firmware)).not.toThrow()
    expect(() => validateProtectedInstruction('compare ' + firmware + ' with ' + report)).not.toThrow()
    expect(() => validateProtectedInstruction('记录结果')).not.toThrow()
  })

  it('rejects explicitly named local paths in a protected instruction', () => {
    expect(() => validateProtectedInstruction('verify /tmp/out')).toThrow()
    expect(() => validateProtectedInstruction('verify ~/out')).toThrow()
    expect(() => validateProtectedInstruction('verify "./out"')).toThrow()
  })

  it('rejects relative paths alongside approved parameters', () => {
    expect(() => validateProtectedInstruction(firmware + ' ../logs')).toThrow()
    expect(() => validateProtectedInstruction('diff build/out ' + firmware)).toThrow()
    expect(() => validateProtectedInstruction('select ' + report)).not.toThrow()
  })

  it('recognizes protected Windows file paths', () => {
    expect(() => validateProtectedInstruction('open C:\\Temp\\out')).toThrow()
    expect(() => validateProtectedInstruction('open .\\out')).toThrow()
    expect(() => validateProtectedInstruction('open ' + firmware)).not.toThrow()
  })

  it('rejects bare firmware, archive and log filenames', () => {
    expect(() => validateProtectedInstruction('flash latest.rom')).toThrow()
    expect(() => validateProtectedInstruction('unpack latest.tgz')).toThrow()
    expect(() => validateProtectedInstruction('inspect output.log')).toThrow()
  })

  it('allows ordinary command parameters to interpolate bindings', () => {
    const used = new Set<string>()
    expect(renderParameters({ arg: '--report=' + report }, paths, false, used)).toEqual({
      arg: '--report=artifact://检查/report'
    })
    expect([...used]).toEqual(['report'])
    expect(() => renderParameters({ arg: '--report=' + report }, paths, true, used)).toThrow()
  })
})
