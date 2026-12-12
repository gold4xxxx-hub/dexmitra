import { useState, type FormEvent } from 'react'
import {
  createPublicClient,
  createWalletClient,
  custom,
  fallback,
  getAddress,
  http,
  parseUnits,
  type Abi,
  type Address,
} from 'viem'
import { bsc } from 'viem/chains'
import { erc20Abi } from './contract'
import { VIP_CONTRACT_ADDRESS, vipContractAbi } from './vipContract'

type VipAction = 'register' | 'invest' | 'reinvest' | 'withdraw'
type VipToken = 'gc' | 'stable'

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

export function VipContractPanel({ account }: { account: Address | null }) {
  const [action, setAction] = useState<VipAction>('register')
  const [sponsor, setSponsor] = useState('')
  const [amount, setAmount] = useState('')
  const [token, setToken] = useState<VipToken>('stable')
  const [actionResult, setActionResult] = useState('')
  const [actionError, setActionError] = useState('')
  const [actionBusy, setActionBusy] = useState(false)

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
        if (!amount || Number(amount) <= 0) throw new Error('Enter a valid amount.')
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

  return (
    <section className="vip-contract-panel" aria-label="VIP contract functions">
      <div className="page-heading">
        <div>
          <p className="eyebrow">VIP CONTRACT · BSC</p>
          <h1>VIP functions</h1>
          <p className="subheading">Register, invest, re-invest, and withdraw with the VIP contract.</p>
        </div>
      </div>

      <div className="vip-contract-card">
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
              <label className="vip-contract-field">
                <span>Sponsor address</span>
                <input
                  value={sponsor}
                  onChange={(event) => setSponsor(event.target.value)}
                  placeholder="0x..."
                  required
                />
              </label>
            )}

            {action !== 'register' && (
              <label className="vip-contract-field">
                <span>Token</span>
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
                  min="0"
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

      </div>
    </section>
  )
}
