import { Suspense, type ReactNode } from "react";
import type { Metadata } from "next";
import { ThemeProvider, themeBootstrapScript } from "@/components/theme-provider";
import { WorkspaceShell } from "@/components/workspace-shell";
import { AuthGate } from "@/components/auth-gate";
import { VeytrixLoader } from "@/components/veytrix-loader";
import "./globals.css";
import "./theme-black-gold.css";
import "./news-ui.css";
import "./chart-ui.css";
import "./loader-ui.css";
import "./history-ui.css";
import "./mt5-ui.css";
import "./shell-ui.css";
import "./market-terminal.css";

export const metadata: Metadata = {
  title: {
    default: "VEYTRIX | Trading workspace",
    template: "%s | VEYTRIX",
  },
  description:
    "A transparent forex workspace for market data, charts, and trading tools.",
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: themeBootstrapScript }} />
      </head>
      <body>
        <ThemeProvider>
          <Suspense fallback={<VeytrixLoader variant="fullscreen" />}>
            <AuthGate>
              <WorkspaceShell>{children}</WorkspaceShell>
            </AuthGate>
          </Suspense>
        </ThemeProvider>
      </body>
    </html>
  );
}
