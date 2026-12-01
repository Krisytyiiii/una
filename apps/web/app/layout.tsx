import type { Metadata } from "next";
import type { ReactNode } from "react";
import { Roboto } from "next/font/google";
import "./globals.css";
import { Toaster } from "sonner";
import { cn } from "@/lib/utils";
import { QueryProvider } from "@/components/providers/query-provider";
import { ThemeProvider } from "@/components/providers/theme-provider";
import { RoutePendingProvider } from "@/components/shared/route-pending";
import { RealtimeProvider } from "@/components/shared/realtime-provider";
import { NotificationSoundProvider } from "@/components/shared/notification-sound";

const roboto = Roboto({
  subsets: ["latin"],
  weight: ["400", "500", "700"],
  style: ["normal", "italic"],
  variable: "--font-roboto",
  display: "swap",
});

export const metadata: Metadata = {
  title: "Chekie",
  description:
    "Chekie is Davao Oriental State University's safe, calm counseling companion: online booking, PSS-10 check-ins, secure anonymity, real-time chat, and analytics for early intervention.",
  icons: {
    icon: "/images/favicon.png",
    apple: "/images/favicon.png",
  },
};

export default function RootLayout({
  children,
}: {
  children: ReactNode;
}) {
  return (
    <html lang="en" className="scroll-smooth" suppressHydrationWarning>
      <body
        className={cn(
          roboto.variable,
          "min-h-screen bg-cream font-body text-ink"
        )}
      >
        {/* The app is light-only. Strip any stale `.dark` class or saved
            preference before first paint so an older build never flashes a
            navy frame on the way in. */}
        <script
          dangerouslySetInnerHTML={{
            __html: `(function(){try{var r=document.documentElement;r.classList.remove("dark");r.dataset.theme="light";r.style.colorScheme="light";localStorage.removeItem("chekie-theme");}catch(e){}})();`,
          }}
        />
        <a
          href="#main"
          className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-[100] focus:rounded-full focus:bg-ink focus:px-5 focus:py-2 focus:text-white"
        >
          Skip to content
        </a>
        {/* Single instance for the whole app — survives route-group changes
            ((admin)/(staff)/(counselor) layouts remount), so pending state and
            the overlay never flicker mid-navigation. */}
        <ThemeProvider>
          <QueryProvider>
            {/* One realtime channel per session lives here — bell counts,
                toasts, and inbox patches for every page, no per-page channels. */}
            {/* Sound preference sits above realtime so an INSERT can play one
                tone per event without any per-page audio code. */}
            <NotificationSoundProvider>
              <RealtimeProvider>
                <RoutePendingProvider>{children}</RoutePendingProvider>
              </RealtimeProvider>
            </NotificationSoundProvider>
          </QueryProvider>
        </ThemeProvider>
        {/* App-wide toasts — top-right, 2s auto-dismiss, closable (see globals.css). */}
        <Toaster position="top-right" duration={2000} closeButton gap={8} />
      </body>
    </html>
  );
}
