using System.IO;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Windows;

namespace CafeTime.Client;

/// <summary>
/// Keeps one WebSocket open to the CafeTime server, reconnecting every 3 seconds when it drops.
/// Events are raised on the UI thread.
/// </summary>
internal sealed class ServerConnection : IDisposable
{
    private readonly ClientConfig _config;
    private readonly CancellationTokenSource _cts = new();
    private readonly SemaphoreSlim _sendLock = new(1, 1);
    private ClientWebSocket? _socket;

    /// <summary>Who is playing, or null. Sent when connecting, so a session survives a server restart.</summary>
    public volatile string? CurrentUser;

    public event Action<string, JsonElement>? MessageReceived;
    public event Action<bool>? ConnectionChanged;

    /// <summary>Last time anything arrived from the server. The server sends the time every 5 seconds during a session.</summary>
    public DateTime LastMessageUtc { get; private set; } = DateTime.UtcNow;

    public bool IsConnected => _socket?.State == WebSocketState.Open;

    public ServerConnection(ClientConfig config) => _config = config;

    public void Start() => _ = Task.Run(RunAsync);

    public void Send(object payload) => _ = SendAsync(payload);

    /// <summary>One screen picture. Waits for the send, so a slow network gets fewer pictures instead of a queue.</summary>
    public Task SendFrameAsync(byte[] jpeg) => SendAsync(jpeg, WebSocketMessageType.Binary);

    private async Task RunAsync()
    {
        while (!_cts.IsCancellationRequested)
        {
            using (var socket = new ClientWebSocket())
            {
                socket.Options.KeepAliveInterval = TimeSpan.FromSeconds(15);
                try
                {
                    using (var connectTimeout = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token))
                    {
                        connectTimeout.CancelAfter(TimeSpan.FromSeconds(10));
                        await socket.ConnectAsync(new Uri(_config.ServerUrl), connectTimeout.Token);
                    }
                    _socket = socket;
                    LastMessageUtc = DateTime.UtcNow;
                    await SendAsync(new { type = "hello", pcName = _config.PcName, key = _config.ClientKey, version = AppInfo.Version, inSession = CurrentUser });
                    OnUi(() => ConnectionChanged?.Invoke(true));

                    using var heartbeatCts = CancellationTokenSource.CreateLinkedTokenSource(_cts.Token);
                    var heartbeat = HeartbeatAsync(heartbeatCts.Token);
                    await ReceiveLoopAsync(socket, _cts.Token);
                    heartbeatCts.Cancel();
                    try { await heartbeat; } catch (OperationCanceledException) { }
                }
                catch (Exception ex) when (!_cts.IsCancellationRequested)
                {
                    Log.Write("Connection error: " + ex.Message);
                }
                catch (OperationCanceledException)
                {
                    break;
                }
                finally
                {
                    _socket = null;
                    OnUi(() => ConnectionChanged?.Invoke(false));
                }
            }

            try { await Task.Delay(3000, _cts.Token); }
            catch (OperationCanceledException) { break; }
        }
    }

    private async Task HeartbeatAsync(CancellationToken token)
    {
        while (!token.IsCancellationRequested)
        {
            await Task.Delay(5000, token);
            await SendAsync(new { type = "heartbeat" });
        }
    }

    private async Task ReceiveLoopAsync(ClientWebSocket socket, CancellationToken token)
    {
        var buffer = new byte[16 * 1024];
        using var message = new MemoryStream();
        while (socket.State == WebSocketState.Open && !token.IsCancellationRequested)
        {
            var result = await socket.ReceiveAsync(new ArraySegment<byte>(buffer), token);
            if (result.MessageType == WebSocketMessageType.Close)
            {
                Log.Write($"Server closed the connection: {result.CloseStatus} {result.CloseStatusDescription}");
                break;
            }
            message.Write(buffer, 0, result.Count);
            if (!result.EndOfMessage) continue;

            var json = Encoding.UTF8.GetString(message.ToArray());
            message.SetLength(0);
            LastMessageUtc = DateTime.UtcNow;
            try
            {
                using var doc = JsonDocument.Parse(json);
                var root = doc.RootElement.Clone();
                var type = root.TryGetProperty("type", out var t) ? t.GetString() ?? "" : "";
                OnUi(() => MessageReceived?.Invoke(type, root));
            }
            catch (JsonException)
            {
                Log.Write("Ignored a message that was not JSON.");
            }
        }
    }

    private Task SendAsync(object payload) => SendAsync(JsonSerializer.SerializeToUtf8Bytes(payload), WebSocketMessageType.Text);

    private async Task SendAsync(byte[] bytes, WebSocketMessageType type)
    {
        var socket = _socket;
        if (socket is null || socket.State != WebSocketState.Open) return;
        await _sendLock.WaitAsync();
        try
        {
            await socket.SendAsync(new ArraySegment<byte>(bytes), type, true, _cts.Token);
        }
        catch (Exception ex)
        {
            Log.Write("Send failed: " + ex.Message);
        }
        finally
        {
            _sendLock.Release();
        }
    }

    private static void OnUi(Action action) => Application.Current?.Dispatcher.BeginInvoke(action);

    public void Dispose()
    {
        _cts.Cancel();
    }
}
