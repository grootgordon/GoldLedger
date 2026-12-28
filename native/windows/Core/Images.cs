namespace GoldLedger.Core;

public static class Images
{
    public const int MaxBytes = 10 * 1024 * 1024;
    public static string Format(ReadOnlySpan<byte> data)
    {
        if (data.Length is < 12 or > MaxBytes)
            throw new LedgerError("每张图片不能超过 10 MB，也不能是空文件。");
        if (data.StartsWith((ReadOnlySpan<byte>)[137,80,78,71,13,10,26,10])) return "png";
        if (data[0] == 255 && data[1] == 216 && data[2] == 255) return "jpeg";
        if (data[..4].SequenceEqual("RIFF"u8) && data[8..12].SequenceEqual("WEBP"u8)) return "webp";
        throw new LedgerError("请选择 PNG、JPEG 或静态 WebP 图片。");
    }

    public static Prepared Attach(Book book, Entry row, int payment, IReadOnlyList<byte[]> originals)
    {
        if (!book.CanWrite || row.IsVoid || payment < -1 || payment >= row.Pays.Length)
            throw new LedgerError("这张单或收付款不能再添加凭证。");
        if (originals.Count is < 1 or > 9) throw new LedgerError("每次请选择 1 至 9 张图片。");
        if (originals.Sum(f => (long)f.Length) > 24 * 1024 * 1024)
            throw new LedgerError("图片总量过大，请分次补图。");
        var type = payment == -1 ? row.Type + "凭证" : row.T == 5 ? "收款凭证" : "付款凭证";
        var files = originals.Select(f => new Picture(type, "文件",
            "data:image/" + Format(f) + ";base64," + Convert.ToBase64String(f))).ToArray();
        var target = payment == -1 ? "业务单" : $"第 {payment + 1} 笔" + (row.T == 5 ? "收款" : "付款");
        if (payment >= 0) target += "　" + Ledger.Money(row.Pays[payment].Amount) + "　" + row.Pays[payment].Time;
        return new(new { action = "attach", reference = row.Id, payment, files },
            "核对凭证", [row.Id, target, $"添加 {files.Length} 张原图，请核对内容与归属。"], ChangeKind.Attach, Reviewed:book, Target:row);
    }
}
