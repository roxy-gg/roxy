$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
Add-Type -ReferencedAssemblies System.Speech -TypeDefinition @'
using System;
using System.Speech.Synthesis;
using System.Collections.Generic;
public class LocalNarration {
    public static List<object> Record(string text, string file) {
        var words = new List<object>();
        using (var speaker = new SpeechSynthesizer()) {
            speaker.SetOutputToWaveFile(file);
            speaker.SpeakProgress += (sender, e) => {
                if (!String.IsNullOrWhiteSpace(e.Text)) {
                    words.Add(new {w = e.Text, s = e.AudioPosition.TotalSeconds});
                }
            };
            speaker.Speak(text);
        }
        return words;
    }
}
'@
$dir = (Get-Location).Path
$text = (Get-Content -Raw -Encoding UTF8 -LiteralPath scene.json | ConvertFrom-Json).narration
$words = [LocalNarration]::Record($text, (Join-Path $dir 'narration.wav'))
ConvertTo-Json -InputObject @($words.ToArray()) -Compress | Set-Content -LiteralPath speech.json -Encoding UTF8
