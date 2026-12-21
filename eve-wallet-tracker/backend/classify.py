"""把 ESI journal 的 ref_type 归类，并识别「已绑定角色之间的内部互转」。

ref_type 枚举较多，下面只覆盖常用项，未命中的归入「其他」。
如需精确到某个类型，可在 ESI Swagger 里查 journal 接口的 ref_type 枚举后增补 _MAP。
"""

BOUNTY = "赏金"
CONTRACT = "合同"
TRADE = "交易"
DONATION = "捐赠"
OTHER = "其他"

_MAP = {
    # 赏金 / 任务
    "bounty_prizes": BOUNTY,
    "bounty_prize": BOUNTY,
    "agent_mission_reward": BOUNTY,
    "agent_mission_time_bonus_reward": BOUNTY,
    "agent_miscellaneous": BOUNTY,
    "ess_escrow_transfer": BOUNTY,
    # 合同
    "contract_price_payment": CONTRACT,
    "contract_price_payment_corp": CONTRACT,
    "contract_brokers_fee": CONTRACT,
    "contract_brokers_fee_corp": CONTRACT,
    "contract_deposit": CONTRACT,
    "contract_deposit_refund": CONTRACT,
    "contract_collateral": CONTRACT,
    "contract_collateral_refund": CONTRACT,
    "contract_reward": CONTRACT,
    "contract_reward_deposited": CONTRACT,
    "contract_reward_deposited_corp": CONTRACT,
    "contract_auction_bid": CONTRACT,
    "contract_auction_bid_corp": CONTRACT,
    "contract_auction_bid_refund": CONTRACT,
    # 市场交易
    "market_transaction": TRADE,
    "market_escrow": TRADE,
    "broker_fee": TRADE,
    "transaction_tax": TRADE,
    "market_fine_paid": TRADE,
    "market_provision": TRADE,
    # 玩家间转账 / 捐赠
    "player_donation": DONATION,
    "player_trading": DONATION,
}

# 视作「内部互转候选」的 ref_type
_INTERNAL_TYPES = {"player_donation", "player_trading"}


def category(ref_type: str) -> str:
    return _MAP.get(ref_type, OTHER)


def is_internal(entry: dict, bound_ids: set) -> bool:
    """判断该流水是否为「两个已绑定角色之间的互转」。

    journal 中 second_party_id 是交易对手方；若它在已绑定角色集合里，
    说明 A→B 的转账（A、B 都是我绑定的角色），按模板默认两边都不计入外部收支。
    """
    if entry.get("ref_type") not in _INTERNAL_TYPES:
        return False
    return entry.get("second_party_id") in bound_ids
