using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using GoldLedger.Core;

namespace GoldLedger.Desktop;

// The only file in this folder is a DPAPI envelope for this Windows profile.
// Never serialize PasswordBox input, a transaction body or an image.
internal sealed class Vault : IVault
{
    private static readonly byte[] Purpose = Encoding.UTF8.GetBytes("GoldLedger.Native.session.1");
    private readonly string folder = Path.Combine(
        Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"GoldLedger.Native");
    private string Pathname => Path.Combine(folder, "access.bin");

    public Access? Read()
    {
        byte[]? plain = null;
        try
        {
            using var file = new FileStream(Pathname, FileMode.Open, FileAccess.Read, FileShare.Read);
            if (file.Length is <= 0 or > 16384) throw new IOException();
            var bytes = new byte[(int)file.Length];
            file.ReadExactly(bytes);
            plain = ProtectedData.Unprotect(bytes, Purpose, DataProtectionScope.CurrentUser);
            var saved = JsonSerializer.Deserialize<Access>(plain);
            if (saved == null || string.IsNullOrWhiteSpace(saved.Origin) || string.IsNullOrWhiteSpace(saved.Token) ||
                saved.Pending != null && string.IsNullOrWhiteSpace(saved.Pending.Id)) throw new JsonException();
            return saved;
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException) { return null; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or
                                     CryptographicException or JsonException)
        {
            throw new LedgerError("无法读取本机登录和核对记录。请在其他设备核对原单和登录状态，避免重复记账。");
        }
        finally { if (plain != null) CryptographicOperations.ZeroMemory(plain); }
    }

    public bool Write(Access? access)
    {
        string? staging = null;
        try
        {
            if (access == null)
            {
                File.Delete(Pathname);
                return true;
            }
            Directory.CreateDirectory(folder);
            var plain = JsonSerializer.SerializeToUtf8Bytes(access);
            byte[] encrypted;
            try { encrypted = ProtectedData.Protect(plain, Purpose, DataProtectionScope.CurrentUser); }
            finally { CryptographicOperations.ZeroMemory(plain); }
            staging = Path.Combine(folder, Guid.NewGuid().ToString("N") + ".tmp");
            using (var file = new FileStream(staging, FileMode.CreateNew, FileAccess.Write, FileShare.None,
                4096, FileOptions.WriteThrough))
            {
                file.Write(encrypted);
                file.Flush(true);
            }
            File.Move(staging, Pathname, true);
            return true;
        }
        catch (DirectoryNotFoundException) when (access == null) { return true; }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException or CryptographicException)
        {
            return false;
        }
        finally
        {
            if (staging != null)
            {
                try { File.Delete(staging); }
                catch (Exception error) when (error is IOException or UnauthorizedAccessException) { }
            }
        }
    }
}
