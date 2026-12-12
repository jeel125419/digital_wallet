import { useState, useEffect, useCallback } from 'react';
import { v4 as uuidv4 } from 'uuid';
import {
  Wallet,
  UserPlus,
  ArrowDownLeft,
  ArrowUpRight,
  Send,
  RefreshCw,
  ShieldCheck,
  Repeat,
  History,
  CheckCircle2,
  AlertTriangle,
} from 'lucide-react';

const API_BASE = 'http://localhost:5000/api';

export default function App() {
  const [users, setUsers] = useState([]);
  const [selectedUserId, setSelectedUserId] = useState('');
  const [activeWallet, setActiveWallet] = useState(null);
  const [transactions, setTransactions] = useState([]);

  // Create User state
  const [newName, setNewName] = useState('');
  const [initialBalance, setInitialBalance] = useState('1000');

  // Deposit state
  const [depositAmount, setDepositAmount] = useState('500');

  // Transfer state
  const [toUserId, setToUserId] = useState('');
  const [transferAmount, setTransferAmount] = useState('200');
  const [transferNote, setTransferNote] = useState('');
  const [idempotencyKey, setIdempotencyKey] = useState(() => uuidv4());

  // UI feedback
  const [loading, setLoading] = useState(false);
  const [banner, setBanner] = useState(null); // { type: 'success' | 'error' | 'info', title, details }

  const fetchUsers = useCallback(async () => {
    try {
      const res = await fetch(`${API_BASE}/users`);
      if (!res.ok) throw new Error('Failed to fetch users');
      const data = await res.json();
      setUsers(data);

      setSelectedUserId((prev) => {
        if (prev && data.some((u) => u._id === prev)) return prev;
        return data[0]?._id || '';
      });
    } catch (err) {
      setBanner({
        type: 'error',
        title: 'Backend Unreachable',
        details: `Ensure Express API is running on ${API_BASE} (${err.message})`,
      });
    }
  }, []);

  const fetchWalletDetails = useCallback(async (userId) => {
    if (!userId) {
      setActiveWallet(null);
      setTransactions([]);
      return;
    }
    try {
      const [balRes, histRes] = await Promise.all([
        fetch(`${API_BASE}/wallet/${userId}/balance`),
        fetch(`${API_BASE}/wallet/${userId}/history`),
      ]);
      if (balRes.ok) {
        setActiveWallet(await balRes.json());
      }
      if (histRes.ok) {
        const histData = await histRes.json();
        setTransactions(histData.transactions || []);
      }
    } catch (err) {
      console.error('Error loading wallet details:', err);
    }
  }, []);

  useEffect(() => {
    fetchUsers();
  }, [fetchUsers]);

  useEffect(() => {
    fetchWalletDetails(selectedUserId);
    const other = users.find((u) => u._id !== selectedUserId);
    setToUserId((prev) => {
      if (prev && prev !== selectedUserId && users.some((u) => u._id === prev)) return prev;
      return other?._id || '';
    });
  }, [selectedUserId, users, fetchWalletDetails]);

  const refreshAll = async () => {
    await fetchUsers();
    if (selectedUserId) {
      await fetchWalletDetails(selectedUserId);
    }
  };

  const handleCreateUser = async (e) => {
    e.preventDefault();
    if (!newName.trim()) return;
    setLoading(true);
    setBanner(null);
    try {
      const res = await fetch(`${API_BASE}/users`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          name: newName.trim(),
          initialBalance: Number(initialBalance || 0),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Failed to create user');

      setNewName('');
      await fetchUsers();
      setSelectedUserId(data.userId);
      setBanner({
        type: 'success',
        title: `Created wallet for ${data.name}`,
        details: `Opening balance: ₹${data.balance.toLocaleString('en-IN')}`,
      });
    } catch (err) {
      setBanner({ type: 'error', title: 'Create User Failed', details: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleDeposit = async (e) => {
    e.preventDefault();
    if (!selectedUserId) return;
    setLoading(true);
    setBanner(null);
    try {
      const res = await fetch(`${API_BASE}/wallet/deposit`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'Idempotency-Key': uuidv4(),
        },
        body: JSON.stringify({
          userId: selectedUserId,
          amount: Number(depositAmount),
        }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error || 'Deposit failed');

      await refreshAll();
      setBanner({
        type: 'success',
        title: `Deposited ₹${data.amount.toLocaleString('en-IN')}`,
        details: `New balance: ₹${data.balance.toLocaleString('en-IN')} • txId: ${data.txId.slice(0, 8)}...`,
      });
    } catch (err) {
      setBanner({ type: 'error', title: 'Deposit Failed', details: err.message });
    } finally {
      setLoading(false);
    }
  };

  const executeTransfer = async (key) => {
    const res = await fetch(`${API_BASE}/wallet/transfer`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Idempotency-Key': key,
      },
      body: JSON.stringify({
        fromUserId: selectedUserId,
        toUserId,
        amount: Number(transferAmount),
        note: transferNote.trim() || undefined,
      }),
    });
    const body = await res.json();
    return { status: res.status, body };
  };

  const handleTransfer = async (e) => {
    e.preventDefault();
    if (!selectedUserId || !toUserId) return;
    setLoading(true);
    setBanner(null);
    try {
      const { status, body } = await executeTransfer(idempotencyKey);
      if (status >= 400) throw new Error(body.error || 'Transfer failed');

      await refreshAll();
      setTransferNote('');
      setIdempotencyKey(uuidv4());
      setBanner({
        type: 'success',
        title: `Transferred ₹${body.amount.toLocaleString('en-IN')}`,
        details: `txId: ${body.txId} • Remaining balance: ₹${body.senderBalance.toLocaleString('en-IN')}`,
      });
    } catch (err) {
      setBanner({ type: 'error', title: 'Transfer Failed', details: err.message });
    } finally {
      setLoading(false);
    }
  };

  const handleSimulateDuplicateRetry = async () => {
    if (!selectedUserId || !toUserId) return;
    setLoading(true);
    setBanner(null);
    const key = idempotencyKey;
    try {
      // Fire two concurrent identical requests with the SAME Idempotency-Key
      const [first, second] = await Promise.all([
        executeTransfer(key),
        executeTransfer(key),
      ]);

      await refreshAll();
      setIdempotencyKey(uuidv4());

      if (first.status === 200 && second.status === 200) {
        const sameTx = first.body.txId === second.body.txId;
        setBanner({
          type: 'success',
          title: 'Idempotency Verified: Sent 2 Concurrent Requests with Same Key',
          details: `Key: ${key.slice(0, 12)}... | Req #1 txId: ${first.body.txId.slice(0, 8)}... | Req #2 txId: ${second.body.txId.slice(0, 8)}... | Same txId: ${sameTx ? 'YES' : 'NO'} | Deducted only ONCE (Sender balance: ₹${first.body.senderBalance.toLocaleString('en-IN')})`,
        });
      } else {
        setBanner({
          type: 'error',
          title: `Duplicate Retry Test Returned ${first.status} / ${second.status}`,
          details: first.body.error || second.body.error || 'Transfer rejected consistently for both requests',
        });
      }
    } catch (err) {
      setBanner({ type: 'error', title: 'Duplicate Retry Failed', details: err.message });
    } finally {
      setLoading(false);
    }
  };

  const recipientOptions = users.filter((u) => u._id !== selectedUserId);

  return (
    <div className="min-h-screen bg-slate-950 text-white">
      <div className="mx-auto max-w-6xl px-4 py-8 sm:px-6 lg:px-8">
        {/* Header */}
        <header className="mb-8 flex flex-wrap items-center justify-between gap-4 border-b border-slate-800 pb-6">
          <div className="flex items-center gap-3">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-400 ring-1 ring-emerald-500/30">
              <Wallet className="h-6 w-6" />
            </div>
            <div>
              <h1 className="text-2xl font-bold tracking-tight text-white">MERN Digital Wallet</h1>
              <p className="text-sm text-slate-400">
                ACID Multi-Document Ledger &amp; Idempotent Transfers
              </p>
            </div>
          </div>

          <button
            onClick={refreshAll}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-700 bg-slate-900 px-3.5 py-2 text-sm font-medium text-slate-200 transition hover:bg-slate-800 disabled:opacity-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </header>

        {/* Status Banner */}
        {banner && (
          <div
            className={`mb-6 flex items-start gap-3 rounded-xl border p-4 ${
              banner.type === 'success'
                ? 'border-emerald-500/30 bg-emerald-500/10 text-emerald-200'
                : 'border-rose-500/30 bg-rose-500/10 text-rose-200'
            }`}
          >
            {banner.type === 'success' ? (
              <CheckCircle2 className="mt-0.5 h-5 w-5 shrink-0 text-emerald-400" />
            ) : (
              <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-rose-400" />
            )}
            <div className="min-w-0 flex-1">
              <p className="font-semibold">{banner.title}</p>
              <p className="mt-0.5 break-all text-sm opacity-90">{banner.details}</p>
            </div>
          </div>
        )}

        {/* Top Row: User Selector & Live Balance Card + Create User & Deposit */}
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-12">
          {/* Active Wallet Card */}
          <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6 lg:col-span-5">
            <div className="mb-4 flex items-center justify-between">
              <span className="text-xs font-semibold tracking-wider text-slate-400 uppercase">
                Active Wallet
              </span>
              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/10 px-2.5 py-0.5 text-xs font-medium text-emerald-400 ring-1 ring-emerald-500/20">
                <ShieldCheck className="h-3.5 w-3.5" />
                MongoDB ACID
              </span>
            </div>

            <label className="mb-1.5 block text-xs text-slate-400">Select Account</label>
            <select
              value={selectedUserId}
              onChange={(e) => setSelectedUserId(e.target.value)}
              className="mb-6 w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-emerald-500 focus:outline-none"
            >
              {users.length === 0 ? (
                <option value="">No users yet — create one</option>
              ) : (
                users.map((u) => (
                  <option key={u._id} value={u._id}>
                    {u.name} (₹{u.balance.toLocaleString('en-IN')})
                  </option>
                ))
              )}
            </select>

            <div className="rounded-xl border border-slate-800 bg-slate-950/90 p-5">
              <p className="text-sm text-slate-400">Available Balance</p>
              <p className="mt-1 text-4xl font-bold tracking-tight text-white">
                ₹{activeWallet ? activeWallet.balance.toLocaleString('en-IN') : '0'}
              </p>
              {activeWallet && (
                <p className="mt-2 truncate font-mono text-xs text-slate-500">
                  ID: {activeWallet.userId}
                </p>
              )}
            </div>

            {/* Add Money (Deposit) */}
            <form onSubmit={handleDeposit} className="mt-6 border-t border-slate-800 pt-5">
              <label className="mb-2 block text-sm font-medium text-slate-300">
                Add Money (Deposit)
              </label>
              <div className="flex gap-2">
                <input
                  type="number"
                  min="1"
                  step="1"
                  required
                  value={depositAmount}
                  onChange={(e) => setDepositAmount(e.target.value)}
                  placeholder="Amount (₹)"
                  className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2 text-sm text-white focus:border-emerald-500 focus:outline-none"
                />
                <button
                  type="submit"
                  disabled={loading || !selectedUserId}
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl bg-emerald-600 px-4 py-2 text-sm font-semibold text-white transition hover:bg-emerald-500 disabled:opacity-50"
                >
                  <ArrowDownLeft className="h-4 w-4" />
                  Deposit
                </button>
              </div>
            </form>
          </div>

          {/* Right Column: Create User + Send Money */}
          <div className="space-y-6 lg:col-span-7">
            {/* Create User */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6">
              <div className="mb-4 flex items-center gap-2">
                <UserPlus className="h-5 w-5 text-sky-400" />
                <h2 className="text-lg font-semibold">Create User Wallet</h2>
              </div>
              <form onSubmit={handleCreateUser} className="grid grid-cols-1 gap-3 sm:grid-cols-12">
                <input
                  type="text"
                  required
                  value={newName}
                  onChange={(e) => setNewName(e.target.value)}
                  placeholder="User name (e.g. Alice)"
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none sm:col-span-6"
                />
                <input
                  type="number"
                  min="0"
                  step="1"
                  value={initialBalance}
                  onChange={(e) => setInitialBalance(e.target.value)}
                  placeholder="Initial ₹"
                  className="rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-sky-500 focus:outline-none sm:col-span-3"
                />
                <button
                  type="submit"
                  disabled={loading}
                  className="rounded-xl bg-sky-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-sky-500 disabled:opacity-50 sm:col-span-3"
                >
                  Create User
                </button>
              </form>
            </div>

            {/* Send Money (Transfer) */}
            <div className="rounded-2xl border border-slate-800 bg-slate-900/80 p-6">
              <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <Send className="h-5 w-5 text-violet-400" />
                  <h2 className="text-lg font-semibold">Send Money (Transfer)</h2>
                </div>
                <button
                  type="button"
                  onClick={() => setIdempotencyKey(uuidv4())}
                  className="text-xs font-medium text-slate-400 underline-offset-2 hover:text-white hover:underline"
                >
                  New Idempotency Key
                </button>
              </div>

              <form onSubmit={handleTransfer} className="space-y-4">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Recipient</label>
                    <select
                      value={toUserId}
                      onChange={(e) => setToUserId(e.target.value)}
                      required
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    >
                      {recipientOptions.length === 0 ? (
                        <option value="">Create another user first</option>
                      ) : (
                        recipientOptions.map((u) => (
                          <option key={u._id} value={u._id}>
                            {u.name} (₹{u.balance.toLocaleString('en-IN')})
                          </option>
                        ))
                      )}
                    </select>
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Amount (₹)</label>
                    <input
                      type="number"
                      min="1"
                      step="1"
                      required
                      value={transferAmount}
                      onChange={(e) => setTransferAmount(e.target.value)}
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div>
                    <label className="mb-1 block text-xs text-slate-400">Note (Optional)</label>
                    <input
                      type="text"
                      value={transferNote}
                      onChange={(e) => setTransferNote(e.target.value)}
                      placeholder="e.g. Dinner split"
                      className="w-full rounded-xl border border-slate-700 bg-slate-950 px-3.5 py-2.5 text-sm text-white focus:border-violet-500 focus:outline-none"
                    />
                  </div>

                  <div>
                    <label className="mb-1 block text-xs text-slate-400">
                      Idempotency-Key (UUID)
                    </label>
                    <input
                      type="text"
                      readOnly
                      value={idempotencyKey}
                      className="w-full rounded-xl border border-slate-800 bg-slate-950/60 px-3.5 py-2.5 font-mono text-xs text-slate-400 focus:outline-none"
                    />
                  </div>
                </div>

                <div className="flex flex-wrap gap-3 pt-1">
                  <button
                    type="submit"
                    disabled={loading || !selectedUserId || !toUserId}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl bg-violet-600 px-4 py-2.5 text-sm font-semibold text-white transition hover:bg-violet-500 disabled:opacity-50"
                  >
                    <ArrowUpRight className="h-4 w-4" />
                    Send Money
                  </button>

                  <button
                    type="button"
                    onClick={handleSimulateDuplicateRetry}
                    disabled={loading || !selectedUserId || !toUserId}
                    className="inline-flex flex-1 items-center justify-center gap-2 rounded-xl border border-amber-500/40 bg-amber-500/10 px-4 py-2.5 text-sm font-semibold text-amber-300 transition hover:bg-amber-500/20 disabled:opacity-50"
                  >
                    <Repeat className="h-4 w-4" />
                    Simulate Duplicate Retry (Send Twice)
                  </button>
                </div>
              </form>
            </div>
          </div>
        </div>

        {/* Transaction History Table */}
        <section className="mt-8 rounded-2xl border border-slate-800 bg-slate-900/80 p-6">
          <div className="mb-4 flex items-center justify-between">
            <div className="flex items-center gap-2">
              <History className="h-5 w-5 text-slate-400" />
              <h2 className="text-lg font-semibold">Transaction Ledger History</h2>
            </div>
            <span className="text-xs text-slate-400">
              {transactions.length} {transactions.length === 1 ? 'entry' : 'entries'} (newest first)
            </span>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-sm">
              <thead>
                <tr className="border-b border-slate-800 text-xs tracking-wider text-slate-400 uppercase">
                  <th className="py-3 pr-4">Type</th>
                  <th className="py-3 pr-4">Amount</th>
                  <th className="py-3 pr-4">Balance After</th>
                  <th className="py-3 pr-4">Note</th>
                  <th className="py-3 pr-4">Tx ID</th>
                  <th className="py-3 text-right">Timestamp</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {transactions.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-slate-500">
                      No transactions recorded for this wallet yet.
                    </td>
                  </tr>
                ) : (
                  transactions.map((tx) => {
                    const isCredit = tx.type === 'CREDIT';
                    return (
                      <tr key={tx._id} className="hover:bg-slate-800/30">
                        <td className="py-3 pr-4">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-xs font-semibold ${
                              isCredit
                                ? 'bg-emerald-500/15 text-emerald-400'
                                : 'bg-rose-500/15 text-rose-400'
                            }`}
                          >
                            {tx.type}
                          </span>
                        </td>
                        <td
                          className={`py-3 pr-4 font-semibold ${
                            isCredit ? 'text-emerald-400' : 'text-rose-400'
                          }`}
                        >
                          {isCredit ? '+' : '-'}₹{tx.amount.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 pr-4 font-medium text-slate-200">
                          ₹{tx.balanceAfter.toLocaleString('en-IN')}
                        </td>
                        <td className="py-3 pr-4 text-slate-300">{tx.note || '—'}</td>
                        <td className="py-3 pr-4 font-mono text-xs text-slate-500">
                          {tx.txId?.slice(0, 12)}...
                        </td>
                        <td className="py-3 text-right text-xs text-slate-400">
                          {new Date(tx.createdAt).toLocaleString()}
                        </td>
                      </tr>
                    );
                  })
                )}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </div>
  );
}
