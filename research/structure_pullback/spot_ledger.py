"""Frozen BTCUSDT spot paper ledger. No network, account, or order interface."""
from dataclasses import dataclass
from decimal import Decimal as D,ROUND_CEILING,ROUND_FLOOR
from causal_interfaces import execution_gate,linear_planned_unit_loss,exit_minute,active_risk_budget

TICK=D('.01');STEP=D('.00001');FEE=D('.001');SLIP=D('.0005');MAX_QTY=D('120.74349320')

def floor_qty(q):return (q/STEP).to_integral_value(rounding=ROUND_FLOOR)*STEP
def buy_price(opening):return (opening*(1+SLIP)/TICK).to_integral_value(rounding=ROUND_CEILING)*TICK
def sell_price(reference):return (reference*(1-SLIP)/TICK).to_integral_value(rounding=ROUND_FLOOR)*TICK

@dataclass
class Position:
    entry_ms:int
    quantity:D
    entry:D
    fee_entry:D
    stop:D
    exit_reference:D
    planned_budget:D
    planned_loss:D
    signal_close_ms:int
    key:int

class Book:
    def __init__(self,name,active_cash,core_cash,idle_cash):
        self.name=name;self.cash=D(active_cash);self.core_cash=D(core_cash);self.idle_cash=D(idle_cash)
        self.core_qty=D(0);self.core_cost=D(0);self.core_fee=D(0);self.core_entry=None
        self.position=None;self.exit_due=None;self.last_exit_signal_close_ms=-1
        self.fees=D(0);self.turnover=D(0);self.slippage_cost=D(0);self.realized=D(0)
        self.closed=[];self.transactions=[];self.gates=[];self.entries=0

    def initialize_core(self,opening,time):
        if self.core_entry is not None:raise ValueError('Core already initialized')
        if self.core_cash==0:return
        e=buy_price(opening);q=floor_qty(min(self.core_cash/(e*(1+FEE)),MAX_QTY))
        if q<STEP or q*e<D(5):raise ValueError('Initial core not tradable')
        fee=q*e*FEE;cost=q*e+fee;self.core_cash-=cost
        self.core_qty=q;self.core_cost=cost;self.core_fee=fee;self.core_entry=e
        self.fees+=fee;self.turnover+=q*e;self.slippage_cost+=q*(e-opening)
        self.transactions.append({'type':'CORE_BUY','time_ms':time,'quantity':q,'price':e,'fee':fee,'cash_after':self.core_cash,'source_open':opening})
        self.check()

    def active_equity(self,mark):return self.cash+(self.position.quantity*mark if self.position else D(0))
    def equity(self,mark):return self.active_equity(mark)+self.core_cash+self.idle_cash+self.core_qty*mark
    def btc_notional(self,mark):return (self.core_qty+(self.position.quantity if self.position else D(0)))*mark
    def unrealized(self,mark):
        p=self.position
        return p.quantity*(mark-p.entry)-p.fee_entry if p else D(0)

    def enter(self,signal,opening,time):
        gate=execution_gate(signal,time,opening)
        if self.position:gate='BLOCK_POSITION_HELD'
        if signal['signal_close_ms']<=self.last_exit_signal_close_ms:gate='BLOCK_SAME_CLOSE_EXIT'
        record={'time_ms':time,'signal_close_ms':signal['signal_close_ms'],'key':signal['key'],'visible_open':opening,'status':gate}
        if gate!='SIMULATED_GATE_PASS':self.gates.append(record);return record
        e=buy_price(opening);x=sell_price(signal['stop_spot'])
        unit=linear_planned_unit_loss('LONG',e,x,FEE);budget=active_risk_budget(self.cash)
        risk_q=budget/unit;cash_q=self.cash/(e*(1+FEE));q=floor_qty(min(risk_q,cash_q,MAX_QTY))
        if q<STEP or q*e<D(5):
            record.update(status='BLOCK_MINIMUM',quantity=q);self.gates.append(record);return record
        fee=q*e*FEE;cost=q*e+fee
        if cost>self.cash or q*unit>budget:raise AssertionError('Cash/risk overspend')
        self.cash-=cost;self.fees+=fee;self.turnover+=q*e;self.slippage_cost+=q*(e-opening);self.entries+=1
        self.position=Position(time,q,e,fee,signal['stop_spot'],signal['entry_structural_reference'],budget,q*unit,signal['signal_close_ms'],signal['key'])
        record.update(status='SIMULATED_ENTRY',quantity=q,entry=e,entry_fee=fee,planned_budget=budget,planned_loss=q*unit,initial_reference=signal['entry_structural_reference'],stop=signal['stop_spot'],sizing_constraint='RISK' if risk_q<=cash_q else 'CASH')
        self.gates.append(record)
        self.transactions.append({'type':'ACTIVE_BUY','time_ms':time,'quantity':q,'price':e,'fee':fee,'cash_after':self.cash,'source_open':opening,'signal_close_ms':signal['signal_close_ms'],'planned_budget':budget,'planned_loss':q*unit,'stop':signal['stop_spot'],'initial_reference':signal['entry_structural_reference'],'key':signal['key']})
        self.check();return record

    def process_exit(self,time,opening,high,low):
        if not self.position:return None
        due=self.exit_due is not None and time==self.exit_due['due_ms']
        if self.exit_due is not None and time>self.exit_due['due_ms']:raise ValueError('Missing scheduled exit quote')
        r=exit_minute('LONG',opening,high,low,self.position.stop,due,TICK,SLIP)
        if r['reason']=='HOLD':return None
        p=self.position;x=r['price'];fee=p.quantity*x*FEE
        gross=p.quantity*(x-p.entry);net=gross-p.fee_entry-fee
        self.cash+=p.quantity*x-fee;self.realized+=net;self.fees+=fee;self.turnover+=p.quantity*x
        reference=opening if r['at_open'] else p.stop;self.slippage_cost+=p.quantity*(reference-x)
        trade={'entry_ms':p.entry_ms,'exit_ms':time,'exit_at_open':r['at_open'],'quantity':p.quantity,'entry':p.entry,'exit':x,'entry_fee':p.fee_entry,'exit_fee':fee,'gross_pnl':gross,'net_pnl':net,'planned_budget':p.planned_budget,'planned_loss':p.planned_loss,'net_R':net/p.planned_budget,'stop':p.stop,'final_exit_reference':p.exit_reference,'reason':r['reason'],'signal_close_ms':p.signal_close_ms,'key':p.key}
        self.closed.append(trade)
        self.transactions.append({'type':'ACTIVE_SELL','time_ms':time,'quantity':p.quantity,'price':x,'fee':fee,'cash_after':self.cash,'source_open':opening,'reference_price':reference,'reason':r['reason'],'net_pnl':net,'at_open':r['at_open']})
        if self.exit_due:self.last_exit_signal_close_ms=self.exit_due['signal_close_ms']
        self.position=None;self.exit_due=None;self.check();return trade

    def check(self):
        if min(self.cash,self.core_cash,self.idle_cash,self.core_qty)<0:raise AssertionError('Negative balance/borrow')
        if self.position and self.position.quantity<=0:raise AssertionError('Invalid inventory')
        if not all(x.is_finite() for x in (self.cash,self.core_cash,self.idle_cash,self.core_qty)):raise AssertionError('Invalid balance')
