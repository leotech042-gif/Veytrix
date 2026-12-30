import { Body, Controller, Get, HttpCode, Post, Query } from "@nestjs/common";
import type {
  Mt5ActionResult,
  Mt5AutoTradeState,
  Mt5BrokerListResponse,
  Mt5LoginRequest,
  Mt5OrderResult,
  Mt5Status,
} from "@veytrix/shared";
import { AutoTradeService } from "./auto-trade.service";
import { BrokerDirectoryService } from "./broker-directory";
import { Mt5BridgeService } from "./mt5-bridge.service";

@Controller("mt5")
export class Mt5Controller {
  constructor(
    private readonly mt5: Mt5BridgeService,
    private readonly brokers: BrokerDirectoryService,
    private readonly autoTrade: AutoTradeService,
  ) {}

  /** GET /mt5/status — bridge and linked account status. */
  @Get("status")
  status(): Promise<Mt5Status> {
    return this.mt5.status();
  }

  /** GET /mt5/brokers?q=icmarkets — search external broker directories. */
  @Get("brokers")
  searchBrokers(@Query("q") q?: string): Promise<Mt5BrokerListResponse> {
    return this.brokers.search(q);
  }

  /** POST /mt5/login — log in to MT5 with login, server and password. */
  @Post("login")
  @HttpCode(200)
  login(@Body() body: Record<string, unknown>): Promise<Mt5ActionResult> {
    const input: Mt5LoginRequest = {
      login: typeof body?.login === "string" || typeof body?.login === "number" ? String(body.login) : "",
      password: typeof body?.password === "string" ? body.password : "",
      server: typeof body?.server === "string" ? body.server : "",
      broker: typeof body?.broker === "string" ? body.broker : undefined,
    };
    return this.mt5.login(input);
  }

  /** GET /mt5/auto-trade — settings, open positions and today's auto trades. */
  @Get("auto-trade")
  autoTradeState(): Promise<Mt5AutoTradeState> {
    return this.autoTrade.getState();
  }

  /** POST /mt5/auto-trade/settings — change the auto-trade rules. */
  @Post("auto-trade/settings")
  @HttpCode(200)
  async updateAutoTrade(@Body() body: Record<string, unknown>): Promise<Mt5AutoTradeState> {
    this.autoTrade.updateSettings(body ?? {});
    return this.autoTrade.getState();
  }

  /** POST /mt5/auto-trade/scan — run one auto-trade scan now. */
  @Post("auto-trade/scan")
  @HttpCode(200)
  async scanAutoTrade(): Promise<Mt5AutoTradeState> {
    await this.autoTrade.scan();
    return this.autoTrade.getState();
  }

  /** POST /mt5/auto-trade/trade — open one trade for a setup id now. */
  @Post("auto-trade/trade")
  @HttpCode(200)
  tradeSetup(@Body() body: Record<string, unknown>): Promise<Mt5OrderResult> {
    return this.autoTrade.tradeSetup(
      typeof body?.signalId === "string" ? body.signalId : "",
    );
  }

  /** GET /mt5/positions — open positions on the linked account. */
  @Get("positions")
  positions() {
    return this.mt5.positions();
  }

  /** POST /mt5/logout — disconnect the linked MT5 account. */
  @Post("logout")
  @HttpCode(200)
  logout(): Promise<Mt5ActionResult> {
    return this.mt5.logout();
  }
}
