import { useEffect, useState, type FormEvent } from 'react'
import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  getAddress,
  http,
  parseUnits,
  formatUnits,
  type Abi,
  type AbiFunction,
  type Address,
} from 'viem'
import { bsc } from 'viem/chains'
import { erc20Abi } from './contract'
import { VIP_CONTRACT_ADDRESS, vipContractAbi } from './vipContract'

type VipAction = 'register' | 'invest' | 'reinvest' | 'withdraw'
type VipToken = 'gc' | 'stable'
const balanceOfAbi = [
  {
    type: 'function',
    name: 'balanceOf',
    stateMutability: 'view',
    inputs: [{ name: 'account', type: 'address' }],
    outputs: [{ name: '', type: 'uint256' }],
  },
] as const satisfies Abi
type VipBalances = {
  bnb: string
  gc: string
  stable: string
}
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
      if (componentValue === undefined) throw new Error(`Missing tuple field: ${component.name}`)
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

type ContractBalance = {
  address: Address
  usdt: string
  gc: string
}

export function VipContractPanel({
  account,
  contractBalance,
}: {
  account: Address | null
  contractBalance: ContractBalance
}) {
  const [action, setAction] = useState<VipAction>('register')
  const [sponsor, setSponsor] = useState('')
  const [amount, setAmount] = useState('')
  const [token, setToken] = useState<VipToken>('stable')
  const [actionResult, setActionResult] = useState('')
  const [actionError, setActionError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)
  const [contractBalances, setContractBalances] = useState<VipBalances | null>(null)
  const [balanceError, setBalanceError] = useState('')
  const [vipSuperAdmin, setVipSuperAdmin] = useState<Address | null>(null)
  const [vipPendingSuperAdmin, setVipPendingSuperAdmin] = useState<Address | null>(null)
  const [vipAdminStatus, setVipAdminStatus] = useState<number | null>(null)
  const [adminLookupError, setAdminLookupError] = useState('')
  const [functionName, setFunctionName] = useState<string>(vipFunctions[0].name)
  const [inputValues, setInputValues] = useState<Record<number, string>>({})
  const [result, setResult] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)

  const selectedFunction = vipFunctions.find((item) => item.name === functionName)!
  const isRead = selectedFunction.stateMutability === 'view' || selectedFunction.stateMutability === 'pure'
  const isVipAdmin = Boolean(
    account && (
      (vipSuperAdmin && account.toLowerCase() === vipSuperAdmin.toLowerCase())
      || (vipPendingSuperAdmin && account.toLowerCase() === vipPendingSuperAdmin.toLowerCase())
      || vipAdminStatus === 1
    ),
  )

  useEffect(() => {
    let active = true
    void (async () => {
      try {
        const [superAdmin, pendingSuperAdmin, adminStatus] = await Promise.all([
          publicClient.readContract({
            address: VIP_CONTRACT_ADDRESS,
            abi: vipContractAbi as Abi,
            functionName: 'superAdmin',
          }),
          publicClient.readContract({
            address: VIP_CONTRACT_ADDRESS,
            abi: vipContractAbi as Abi,
            functionName: 'pendingSuperAdmin',
          }),
          account
            ? publicClient.readContract({
              address: VIP_CONTRACT_ADDRESS,
              abi: vipContractAbi as Abi,
              functionName: 'adminStatus',
              args: [account],
            })
            : Promise.resolve(null),
        ])

        if (active) {
          setVipSuperAdmin(superAdmin as Address)
          setVipPendingSuperAdmin(pendingSuperAdmin as Address)
          setVipAdminStatus(adminStatus === null ? null : Number(adminStatus))
          setAdminLookupError('')
        }
      } catch (caught) {
        if (active) setAdminLookupError(readableError(caught))
      }
    })()

    return () => {
      active = false
    }
  }, [account])

  useEffect(() => {
    let active = true

    void (async () => {
      try {
        const [gcAddress, stableAddress] = await Promise.all([
          publicClient.readContract({
            address: VIP_CONTRACT_ADDRESS,
            abi: vipContractAbi as Abi,
            functionName: 'gcToken',
          }),
          publicClient.readContract({
            address: VIP_CONTRACT_ADDRESS,
            abi: vipContractAbi as Abi,
            functionName: 'stableToken',
          }),
        ])
        const [bnbBalance, gcDecimals, stableDecimals, gcBalance, stableBalance] = await Promise.all([
          publicClient.getBalance({ address: VIP_CONTRACT_ADDRESS }),
          publicClient.readContract({
            address: gcAddress as Address,
            abi: erc20Abi,
            functionName: 'decimals',
          }),
          publicClient.readContract({
            address: stableAddress as Address,
            abi: erc20Abi,
            functionName: 'decimals',
          }),
          publicClient.readContract({
            address: gcAddress as Address,
            abi: balanceOfAbi,
            functionName: 'balanceOf',
            args: [VIP_CONTRACT_ADDRESS],
          }),
          publicClient.readContract({
            address: stableAddress as Address,
            abi: balanceOfAbi,
            functionName: 'balanceOf',
            args: [VIP_CONTRACT_ADDRESS],
          }),
        ])

        if (active) {
          setContractBalances({
            bnb: formatUnits(bnbBalance, 18),
            gc: formatUnits(gcBalance as unknown as bigint, Number(gcDecimals)),
            stable: formatUnits(stableBalance as unknown as bigint, Number(stableDecimals)),
          })
        }
      } catch (caught) {
        if (active) setBalanceError(readableError(caught))
      }
    })()

    return () => {
      active = false
    }
  }, [])

  function changeFunction(name: string) {
    setFunctionName(name)
    setInputValues({})
    setResult('')
    setError('')
  }

  async function approveToken(
    walletClient: ReturnType<typeof createWalletClient>,
    tokenAddress: Address,
    requiredAmount: bigint,
  ) {
    if (!account) throw new Error('Connect your wallet first.')
    const allowance = await publicClient.readContract({
      address: tokenAddress,
      abi: erc20Abi,
      functionName: 'allowance',
      args: [account, VIP_CONTRACT_ADDRESS],
    })
    if (allowance >= requiredAmount) return

    const approvalHash = await walletClient.writeContract({
      address: tokenAddress,
      abi: erc20Abi,
      functionName: 'approve',
      args: [VIP_CONTRACT_ADDRESS, requiredAmount],
      account,
      chain: bsc,
    })
    await publicClient.waitForTransactionReceipt({ hash: approvalHash })
  }

  async function executeUserAction(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setActionBusy(true)
    setActionError('')
    setActionResult('')

    try {
      if (!account) throw new Error('Connect your wallet to use VIP actions.')
      if (!window.ethereum) throw new Error('No wallet provider was found.')

      const walletClient = createWalletClient({
        account,
        chain: bsc,
        transport: custom(window.ethereum as never),
      })
      let hash: `0x${string}`

      if (action === 'register') {
        const sponsorAddress = getAddress(sponsor)
        const [stableAddress, registrationFee] = await Promise.all([
          publicClient.readContract({
            address: VIP_CONTRACT_ADDRESS,
            abi: vipContractAbi as Abi,
            functionName: 'stableToken',
          }),
          publicClient.readContract({
            address: VIP_CONTRACT_ADDRESS,
            abi: vipContractAbi as Abi,
            functionName: 'registrationFee',
          }),
        ])
        await approveToken(walletClient, stableAddress as Address, registrationFee as bigint)
        hash = await walletClient.writeContract({
          address: VIP_CONTRACT_ADDRESS,
          abi: vipContractAbi as Abi,
          functionName: 'register',
          args: [sponsorAddress],
          account,
          chain: bsc,
        })
      } else if (action === 'withdraw') {
        hash = await walletClient.writeContract({
          address: VIP_CONTRACT_ADDRESS,
          abi: vipContractAbi as Abi,
          functionName: 'withdraw',
          args: [token === 'gc' ? 0 : 1],
          account,
          chain: bsc,
        })
      } else {
        if (!amount || Number(amount) < 50000) {
          throw new Error('Minimum investment amount is 50,000 USDT/GC.')
        }
        const tokenAddress = await publicClient.readContract({
          address: VIP_CONTRACT_ADDRESS,
          abi: vipContractAbi as Abi,
          functionName: token === 'gc' ? 'gcToken' : 'stableToken',
        })
        const decimals = await publicClient.readContract({
          address: tokenAddress as Address,
          abi: erc20Abi,
          functionName: 'decimals',
        })
        const rawAmount = parseUnits(amount, Number(decimals))
        await approveToken(walletClient, tokenAddress as Address, rawAmount)
        hash = await walletClient.writeContract({
          address: VIP_CONTRACT_ADDRESS,
          abi: vipContractAbi as Abi,
          functionName: 'deposit',
          args: [token === 'gc' ? 0 : 1, rawAmount],
          account,
          chain: bsc,
        })
      }

      await publicClient.waitForTransactionReceipt({ hash })
      setActionResult(`Transaction confirmed: ${hash}`)
    } catch (caught) {
      setActionError(readableError(caught))
    } finally {
      setActionBusy(false)
    }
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
          <h1>VIP dashboard</h1>
          <p className="subheading">Register, invest, re-invest, and withdraw with the VIP contract.</p>
        </div>
      </div>

      <div className="vip-contract-card">
        <div className="vip-contract-summary">
          <div>
            <p className="eyebrow">CONTRACT BALANCE</p>
            <a
              href={`https://bscscan.com/address/${contractBalance.address}`}
              target="_blank"
              rel="noreferrer"
              className="vip-contract-address"
            >
              {contractBalance.address}
            </a>
          </div>
          <div className="vip-contract-balances">
            <div><span>USDT</span><strong>{contractBalance.usdt}</strong></div>
            <div><span>GC</span><strong>{contractBalance.gc}</strong></div>
          </div>
          <div>
            <p className="eyebrow">CONTRACT ADDRESS</p>
            <a
              href={`https://bscscan.com/address/${VIP_CONTRACT_ADDRESS}`}
              target="_blank"
              rel="noreferrer"
              className="vip-contract-address"
            >
              {VIP_CONTRACT_ADDRESS}
            </a>
          </div>
          <div className="vip-contract-balances">
            <div><span>BNB</span><strong>{contractBalances?.bnb ?? 'Loading…'}</strong></div>
            <div><span>GC</span><strong>{contractBalances?.gc ?? 'Loading…'}</strong></div>
            <div><span>Stable</span><strong>{contractBalances?.stable ?? 'Loading…'}</strong></div>
          </div>
          {balanceError && <p className="vip-contract-error" role="alert">{balanceError}</p>}
        </div>

        <div className="vip-user-actions">
          <p className="eyebrow">USER ACTIONS</p>
          <div className="vip-action-tabs">
            {(['register', 'invest', 'reinvest', 'withdraw'] as const).map((item) => (
              <button
                key={item}
                type="button"
                className={action === item ? 'selected' : ''}
                onClick={() => {
                  setAction(item)
                  setActionError('')
                  setActionResult('')
                }}
              >
                {item === 'reinvest' ? 'Re-invest' : item[0].toUpperCase() + item.slice(1)}
              </button>
            ))}
          </div>

          <form onSubmit={(event) => void executeUserAction(event)} className="vip-contract-form">
            {action === 'register' && (
              <>
                <label className="vip-contract-field">
                  <span>Sponsor address</span>
                  <input
                    value={sponsor}
                    onChange={(event) => setSponsor(event.target.value)}
                    placeholder="0x..."
                    required
                  />
                </label>
                <label className="vip-contract-field">
                  <span>Payment token</span>
                  <input value="Stable" readOnly />
                </label>
                <label className="vip-contract-field">
                  <span>Amount</span>
                  <input value="500" readOnly />
                </label>
              </>
            )}

            {action !== 'register' && (
              <label className="vip-contract-field">
                <span>Payment token</span>
                <select value={token} onChange={(event) => setToken(event.target.value as VipToken)}>
                  <option value="gc">GC (Token type 0)</option>
                  <option value="stable">Stable (Token type 1)</option>
                </select>
              </label>
            )}

            {(action === 'invest' || action === 'reinvest') && (
              <label className="vip-contract-field">
                <span>Amount</span>
                <input
                  type="number"
                  min="50000"
                  step="any"
                  value={amount}
                  onChange={(event) => setAmount(event.target.value)}
                  required
                />
              </label>
            )}

            <button className="submit-button" type="submit" disabled={actionBusy}>
              {actionBusy ? 'Processing…' : action === 'reinvest' ? 'Re-invest' : action[0].toUpperCase() + action.slice(1)}
            </button>
          </form>

          {actionError && <p className="vip-contract-error" role="alert">{actionError}</p>}
          {actionResult && <pre className="vip-contract-result">{actionResult}</pre>}
        </div>

        {isVipAdmin && (
          <div className="vip-admin-functions">
            <p className="eyebrow">ADMIN FUNCTIONS · {vipFunctions.length} AVAILABLE</p>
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
        )}

        {adminLookupError && <p className="vip-contract-error" role="alert">{adminLookupError}</p>}
      </div>
    </section>
  )
}
