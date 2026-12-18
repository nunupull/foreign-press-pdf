using System;
using System.Diagnostics;
using System.IO;
using System.Threading;

internal static class Launcher
{
    private static void CopyStream(Stream from, Stream to)
    {
        byte[] buffer = new byte[65536];
        try
        {
            int length;
            while ((length = from.Read(buffer, 0, buffer.Length)) > 0)
            {
                to.Write(buffer, 0, length);
                to.Flush();
            }
        }
        catch (IOException) {}
    }

    private static int Main()
    {
        try
        {
            string folder = AppDomain.CurrentDomain.BaseDirectory;
            string python = File.ReadAllText(Path.Combine(folder, "python-path.txt")).Trim();
            string script = Path.Combine(folder, "native_host.py");
            var settings = new ProcessStartInfo
            {
                FileName = python,
                Arguments = "-B -X utf8 \"" + script + "\"",
                WorkingDirectory = folder,
                CreateNoWindow = true,
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true
            };
            using (Process child = Process.Start(settings))
            {
                var input = new Thread(() =>
                {
                    CopyStream(Console.OpenStandardInput(), child.StandardInput.BaseStream);
                    try { child.StandardInput.BaseStream.Close(); } catch (IOException) {}
                    try
                    {
                        if (!child.WaitForExit(3500))
                        {
                            child.Kill();
                        }
                    }
                    catch (Exception) {}
                });
                input.IsBackground = true;
                input.Start();
                CopyStream(child.StandardOutput.BaseStream, Console.OpenStandardOutput());
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name);
            return 1;
        }
    }
}
