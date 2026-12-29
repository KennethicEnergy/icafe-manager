using System.IO;
using System.Net.Http;
using System.Net.Http.Headers;
using System.Text.Json;

namespace CafeTime.Client;

/// <summary>Sends one file to the CafeTime server, which passes it to the staff.</summary>
internal sealed class PrintSender
{
    private static readonly HttpClient Http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromMinutes(5) };
    private readonly ClientConfig _config;
    private readonly Uri _url;

    public PrintSender(ClientConfig config)
    {
        _config = config;
        var server = new Uri(config.ServerUrl);
        _url = new UriBuilder(server) { Scheme = server.Scheme == "wss" ? "https" : "http", Port = server.Port, Path = "/api/pc/print", Query = "" }.Uri;
    }

    /// <summary>Returns null when it was sent, otherwise what to tell the customer.</summary>
    public async Task<string?> SendAsync(string path, int copies, bool color, string note)
    {
        try
        {
            // Shared, so a document that is still open in Word can be sent.
            await using var file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var request = new HttpRequestMessage(HttpMethod.Post, _url) { Content = new StreamContent(file) };
            request.Content.Headers.ContentType = new MediaTypeHeaderValue("application/octet-stream");
            void Header(string name, string value) => request.Headers.TryAddWithoutValidation(name, Uri.EscapeDataString(value));
            Header("x-client-key", _config.ClientKey);
            Header("x-pc-name", _config.PcName);
            Header("x-file-name", Path.GetFileName(path));
            Header("x-copies", copies.ToString());
            Header("x-color", color ? "1" : "0");
            Header("x-note", note);
            using var response = await Http.SendAsync(request);
            if (response.IsSuccessStatusCode) return null;
            using var body = JsonDocument.Parse(await response.Content.ReadAsStringAsync());
            return body.RootElement.TryGetProperty("error", out var error) ? error.GetString() : "The file was not sent. Try again.";
        }
        catch (IOException ex)
        {
            Log.Write("Print: " + ex.Message);
            return "That file could not be read. Close it in other programs and try again.";
        }
        catch (Exception ex)
        {
            Log.Write("Print: " + ex.Message);
            return "The file was not sent. Try again, or call the staff.";
        }
    }
}
