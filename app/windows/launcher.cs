using System;
using System.Diagnostics;
using System.IO;
using System.Windows.Forms;

namespace McpDesktopLauncher
{
    static class Program
    {
        [STAThread]
        static void Main(string[] args)
        {
            string baseDir = AppDomain.CurrentDomain.BaseDirectory;
            string repoDir = FindRepoRoot(baseDir);
            if (repoDir == null)
            {
                MessageBox.Show(
                    "未找到项目根目录 package.json, 请在仓库目录内运行 install.bat.",
                    "MCP Desktop",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
                return;
            }

            string electronExe = Path.Combine(repoDir, @"node_modules\electron\dist\electron.exe");
            string mainScript = Path.Combine(repoDir, @"desktop\main.cjs");
            if (!File.Exists(electronExe))
            {
                MessageBox.Show(
                    "未找到 Electron 运行时, 请先在项目根目录执行 npm install.",
                    "MCP Desktop",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Warning
                );
                return;
            }

            string argLine = "\"" + mainScript + "\"";
            if (args != null && args.Length > 0)
            {
                for (int i = 0; i < args.Length; i++)
                {
                    argLine += " \"" + args[i].Replace("\"", "\\\"") + "\"";
                }
            }

            ProcessStartInfo psi = new ProcessStartInfo();
            psi.FileName = electronExe;
            psi.Arguments = argLine;
            psi.WorkingDirectory = repoDir;
            psi.UseShellExecute = false;
            psi.CreateNoWindow = true;
            Process.Start(psi);
        }

        static string FindRepoRoot(string startDir)
        {
            DirectoryInfo cur = new DirectoryInfo(startDir);
            for (int depth = 0; depth < 4 && cur != null; depth++)
            {
                if (File.Exists(Path.Combine(cur.FullName, "package.json")) &&
                    File.Exists(Path.Combine(cur.FullName, @"desktop\main.cjs")))
                {
                    return cur.FullName;
                }
                cur = cur.Parent;
            }
            return null;
        }
    }
}
