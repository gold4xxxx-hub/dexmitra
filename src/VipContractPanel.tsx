import { useState, type FormEvent } from 'react'
import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  getAddress,
  http,
  type Abi,
  type AbiFunction,
  type Address,
} from 'viem'
import { bsc } from 'viem/chains'
import { VIP_CONTRACT_ADDRESS, vipContractAbi } from './vipContract'

type VipInput = {
  name: string
  type: string
  components?: readonly VipInput[]
}
type VipFunction = Omit<AbiFunction, 'inputs' | 'outputs'> & {
  inputs: readonly VipInput[]
  outputs: readonly { name?: string; type: string }[]
}

const vipFunctions = (vipContractAbi as Abi).filter(
  (item): item is VipFunction => item.type === 'function',
)

const publicClient = createPublicClient({
  chain: bsc,
  transport: fallback([
    http('https://bsc-dataseed.binance.org/', { retryCount: 0 }),
    http('https://bsc-rpc.publicnode.com', { retryCount: 0 }),
    http(undefined, { retryCount: 0 }),
  ]),
})

function readableError(error: unknown) {
  return error instanceof Error ? error.message : String(error)
}

function parseInput(value: string, input: VipInput): unknown {
  const arrayMatch = input.type.match(/^(.*)\[(\d*)\]$/)
  if (arrayMatch) {
    const parsed = JSON.parse(value) as unknown
    if (!Array.isArray(parsed)) throw new Error(`${input.name || input.type} must be a JSON array.`)
    if (arrayMatch[2] && parsed.length !== Number(arrayMatch[2])) {
      throw new Error(`${input.name || input.type} must contain exactly ${arrayMatch[2]} items.`)
    }
    const elementInput = { ...input, type: arrayMatch[1] } as VipInput
    return parsed.map((item) => parseInput(JSON.stringify(item), elementInput))
  }

  if (input.type === 'tuple' && input.components) {
    const parsed = JSON.parse(value) as unknown
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error(`${input.name || 'Tuple'} must be a JSON object.`)
    }
    const tuple = parsed as Record<string, unknown>
    return input.components.map((component) => {
      const componentValue = tuple[component.name]
      if (componentValue === undefined) {
        throw new Error(`Missing tuple field: ${component.name}`)
      }
      return parseInput(JSON.stringify(componentValue), component)
    })
  }

  if (input.type === 'address') return getAddress(value)
  if (input.type === 'bool') {
    if (value.toLowerCase() === 'true') return true
    if (value.toLowerCase() === 'false') return false
    throw new Error(`${input.name || input.type} must be true or false.`)
  }
  if (input.type.startsWith('uint') || input.type.startsWith('int')) return BigInt(value)
  return value
}

function stringifyResult(value: unknown) {
  return JSON.stringify(
    value,
    (_key, item: unknown) => (typeof item === 'bigint' ? item.toString() : item),
    2,
  )
}

export function VipContractPanel({ account }: { account: Address | null }) {
  const [functionName, setFunctionName] = useState<string>(vipFunctions[0].name)
  const [inputValues, setInputValues] = useState<Record<number, string>>({})
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const selectedFunction = vipFunctions.find((item) => item.name === functionName)!
  const isRead = selectedFunction.stateMutability === 'view' || selectedFunction.stateMutability === 'pure'

  function changeFunction(name: string) {
    setFunctionName(name)
    setInputValues({})
    setResult('')
    setError('')
  }

  async function execute(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setBusy(true)
    setError('')
    setResult('')

    try {
      const args = selectedFunction.inputs.map((input, index) => {
        const value = inputValues[index]
        if (value === undefined || value.trim() === '') {
          throw new Error(`Enter a value for ${input.name || `arg${index + 1}`}.`)
        }
        return parseInput(value, input)
      })

      if (isRead) {
        const response = await publicClient.readContract({
          address: VIP_CONTRACT_ADDRESS,
          abi: vipContractAbi as Abi,
          functionName: selectedFunction.name,
          args: args as never,
        })
        setResult(stringifyResult(response) ?? 'null')
        return
      }

      if (!account) throw new Error('Connect your wallet to run write functions.')
      if (!window.ethereum) throw new Error('No wallet provider was found.')

      const walletClient = createWalletClient({
        account,
        chain: bsc,
        transport: custom(window.ethereum as never),
      })
      const hash = await walletClient.writeContract({
        address: VIP_CONTRACT_ADDRESS,
        abi: vipContractAbi as Abi,
        functionName: selectedFunction.name,
        args: args as never,
        account,
        chain: bsc,
      })
      await publicClient.waitForTransactionReceipt({ hash })
      setResult(`Transaction confirmed: ${hash}`)
    } catch (caught) {
      setError(readableError(caught))
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="vip-contract-panel" aria-label="VIP contract functions">
      <div className="page-heading">
        <div>
          <p className="eyebrow">VIP CONTRACT · BSC</p>
          <h1>VIP functions</h1>
          <p className="subheading">All {vipFunctions.length} functions from the provided GCEarn contract ABI.</p>
        </div>
      </div>

      <div className="vip-contract-card">
        <label className="vip-contract-field">
          <span>Function</span>
          <select value={functionName} onChange={(event) => changeFunction(event.target.value)}>
            {vipFunctions.map((item) => (
              <option key={item.name} value={item.name}>
                {item.name} ({item.stateMutability})
              </option>
            ))}
          </select>
        </label>

        <div className="vip-function-meta">
          <span>{isRead ? 'Read function' : 'Write function'}</span>
          <span>
            Outputs: {selectedFunction.outputs.length
              ? selectedFunction.outputs.map((output) => output.name || output.type).join(', ')
              : 'none'}
          </span>
        </div>

        <form onSubmit={(event) => void execute(event)} className="vip-contract-form">
          {selectedFunction.inputs.map((input, index) => (
            <label className="vip-contract-field" key={`${input.type}-${index}`}>
              <span>{input.name || `arg${index + 1}`} ({input.type})</span>
              <input
                value={inputValues[index] ?? ''}
                onChange={(event) => setInputValues((current) => ({
                  ...current,
                  [index]: event.target.value,
                }))}
                placeholder={input.type.includes('tuple') ? 'JSON object' : input.type.includes('[]') ? 'JSON array' : input.type}
                required
              />
            </label>
          ))}

          <button className="submit-button" type="submit" disabled={busy}>
            {busy ? 'Processing…' : isRead ? 'Read contract' : 'Send transaction'}
          </button>
        </form>

        {error && <p className="vip-contract-error" role="alert">{error}</p>}
        {result && <pre className="vip-contract-result">{result}</pre>}
      </div>
    </section>
  )
}
