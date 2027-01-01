using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Compression;
using System.Linq;
using System.Net;
using System.Net.Sockets;
using System.Text;
using System.Threading;

static class LocalJamHelper {
	static readonly string[] AudioTypes = { ".mp3", ".m4a", ".mp4", ".m4b", ".aac", ".flac", ".wav", ".ogg", ".oga", ".opus" };
	const int MaxHeaderBytes = 32 * 1024;
	static string token, origin, host, usersFolder;

	static void Main(string[] args) {
		var port = args.Length > 0 ? int.Parse(args[0]) : 47831;
		origin = args.Length > 1 ? args[1] : "https://xpui.app.spotify.com";
		usersFolder = args.Length > 2 ? args[2] : Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"Spotify\Users");
		host = "localhost:" + port;
		token = File.ReadAllText(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "token.txt")).Trim();
		if (token.Length < 32) return;

		bool first;
		using (new Mutex(true, @"Local\LocalJamHelper" + port, out first)) {
			if (!first) return;
			if (Socket.OSSupportsIPv6) new Thread(() => Listen(IPAddress.IPv6Loopback, port)) { IsBackground = true }.Start();
			Listen(IPAddress.Loopback, port);
		}
	}

	static void Listen(IPAddress address, int port) {
		var listener = new TcpListener(address, port) { ExclusiveAddressUse = true };
		try { listener.Start(); }
		catch (SocketException) { return; }
		while (true) {
			TcpClient client;
			try { client = listener.AcceptTcpClient(); }
			catch (SocketException) { continue; }
			ThreadPool.QueueUserWorkItem(_ => {
				using (client) {
					try {
						client.ReceiveTimeout = 10000;
						client.SendTimeout = 30000;
						using (var stream = client.GetStream()) Answer(stream);
					}
					catch (Exception) { }
				}
			});
		}
	}

	static void Answer(Stream stream) {
		var lines = ReadHeader(stream);
		if (lines == null) return;
		var request = lines[0].Split(' ');
		var allowed = request.Length == 3 && request[0] == "GET" && Header(lines, "Host") == host && Header(lines, "Origin") == origin
			&& SameText(Parameter(request[1], "t"), token);
		if (!allowed) { SendHead(stream, "403 Forbidden", 0, false); return; }
		var route = request[1].Split('?')[0];
		if (route == "/ping") SendHead(stream, "200 OK", 0, true);
		else if (route == "/file") SendFile(stream, Parameter(request[1], "path"));
		else SendHead(stream, "404 Not Found", 0, true);
	}

	static string[] ReadHeader(Stream stream) {
		var bytes = new List<byte>();
		var buffer = new byte[4096];
		var deadline = DateTime.UtcNow.AddSeconds(10);
		while (bytes.Count < MaxHeaderBytes && DateTime.UtcNow < deadline) {
			var count = stream.Read(buffer, 0, buffer.Length);
			if (count == 0) return null;
			bytes.AddRange(buffer.Take(count));
			var text = Encoding.ASCII.GetString(bytes.ToArray());
			var end = text.IndexOf("\r\n\r\n", StringComparison.Ordinal);
			if (end >= 0) return text.Substring(0, end).Split(new[] { "\r\n" }, StringSplitOptions.None);
		}
		return null;
	}

	static string Header(string[] lines, string name) {
		var line = lines.Skip(1).FirstOrDefault(l => l.StartsWith(name + ":", StringComparison.OrdinalIgnoreCase));
		return line == null ? null : line.Substring(name.Length + 1).Trim();
	}

	static string Parameter(string target, string name) {
		var question = target.IndexOf('?');
		var pair = question < 0 ? null : target.Substring(question + 1).Split('&').FirstOrDefault(p => p.StartsWith(name + "=", StringComparison.Ordinal));
		return pair == null ? null : Uri.UnescapeDataString(pair.Substring(name.Length + 1).Replace('+', ' '));
	}

	static void SendHead(Stream stream, string status, long length, bool readable) {
		var head = "HTTP/1.1 " + status + "\r\nConnection: close\r\nCache-Control: no-store\r\nContent-Type: application/octet-stream\r\nContent-Length: " + length
			+ (readable ? "\r\nAccess-Control-Allow-Origin: " + origin : "") + "\r\n\r\n";
		var bytes = Encoding.ASCII.GetBytes(head);
		stream.Write(bytes, 0, bytes.Length);
	}

	static void SendFile(Stream stream, string path) {
		if (!IsListed(path)) { SendHead(stream, "403 Forbidden", 0, true); return; }
		FileStream file = null;
		try { file = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete); }
		catch (IOException) { }
		catch (UnauthorizedAccessException) { }
		if (file == null) { SendHead(stream, "404 Not Found", 0, true); return; }
		using (file) {
			SendHead(stream, "200 OK", file.Length, true);
			file.CopyTo(stream);
		}
	}

	static bool SameText(string a, string b) {
		if (a == null || a.Length != b.Length) return false;
		var difference = 0;
		for (var i = 0; i < a.Length; i++) difference |= a[i] ^ b[i];
		return difference == 0;
	}

	static bool IsListed(string path) {
		if (string.IsNullOrEmpty(path)) return false;
		try {
			if (!Path.IsPathRooted(path) || Path.GetFullPath(path) != path) return false;
		} catch (Exception) { return false; }
		if (!AudioTypes.Contains(Path.GetExtension(path), StringComparer.OrdinalIgnoreCase)) return false;
		return Paths("watch-sources.bnk").Any(folder => path.StartsWith(folder.TrimEnd('\\') + "\\", StringComparison.OrdinalIgnoreCase))
			|| Paths("local-files.bnk").Contains(path, StringComparer.OrdinalIgnoreCase);
	}

	static IEnumerable<string> Paths(string listName) {
		if (!Directory.Exists(usersFolder)) return new string[0];
		return Directory.GetDirectories(usersFolder).Select(user => Path.Combine(user, listName)).Where(File.Exists).SelectMany(list => PathsIn(ReadList(list)));
	}

	static byte[] ReadList(string file) {
		try { return Unpack(ReadAll(file)); }
		catch (IOException) { }
		catch (UnauthorizedAccessException) { }
		catch (InvalidDataException) { }
		return new byte[0];
	}

	static byte[] ReadAll(string file) {
		using (var input = new FileStream(file, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete))
		using (var copy = new MemoryStream()) {
			input.CopyTo(copy);
			return copy.ToArray();
		}
	}

	static byte[] Unpack(byte[] raw) {
		for (var i = 0; i + 2 < Math.Min(raw.Length, 64); i++) {
			if (raw[i] != 0x1f || raw[i + 1] != 0x8b || raw[i + 2] != 8) continue;
			using (var zip = new GZipStream(new MemoryStream(raw, i, raw.Length - i), CompressionMode.Decompress))
			using (var copy = new MemoryStream()) {
				zip.CopyTo(copy);
				return copy.ToArray();
			}
		}
		return raw;
	}

	static IEnumerable<string> PathsIn(byte[] data) {
		var utf8 = new UTF8Encoding(false, true);
		for (var at = 2; at + 2 < data.Length; at++) {
			var drive = data[at + 1] == ':' && data[at + 2] == '\\' && char.IsLetter((char)data[at]);
			var share = data[at] == '\\' && data[at + 1] == '\\';
			if (!drive && !share || data[at - 1] > 127) continue;
			var length = data[at - 2] > 127 ? (data[at - 1] << 7) | (data[at - 2] & 127) : data[at - 1];
			if (length < 3 || at + length > data.Length) continue;
			string text;
			try { text = utf8.GetString(data, at, length); }
			catch (ArgumentException) { continue; }
			if (!text.Any(char.IsControl)) yield return text;
		}
	}
}
