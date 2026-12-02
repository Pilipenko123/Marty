Attribute VB_Name = "GS1_128"
Option Explicit

' GS1-128 for Word on Windows. No barcode font or external service required.
' The source is ASCII so it can be imported regardless of the Windows code page.
Private Const FNC1 As String = "~"  ' Internal marker; never accepted as input.

Public Sub InsertGS1128()
    Dim inputText As String, widthText As String, heightText As String, alignText As String
    Dim data As String, hri As String, codes As Collection
    Dim widthMM As Double, barMM As Double, units As Long, totalHeight As Double
    Dim svg As String, tmp As String, f As Integer, opened As Boolean
    Dim r As Range, pic As InlineShape, align As Long
    On Error GoTo Failed

    inputText = InputBox(U("0412 0432 0435 0434 0438 0442 0435 0020 0434 0430 043D 043D 044B 0435 0020 0441 0020 0041 0049 0020 0432 0020 0441 043A 043E 0431 043A 0430 0445 003A") & vbCrLf & _
        "(01)09506000134352(17)270531(10)ABC123", "GS1-128", "(01)09506000134352(17)270531(10)ABC123")
    If Len(inputText) = 0 Then Exit Sub
    ParseElements inputText, data, hri
    Set codes = Encode128(data)
    units = SymbolWidth(codes)

    widthText = InputBox(U("0428 0438 0440 0438 043D 0430 0020 043A 043E 0434 0430 0020 0441 0020 043F 043E 043B 044F 043C 0438 002C 0020 043C 043C 0020 0028 0032 0030 2013 0031 0036 0035 0029 003A"), "GS1-128", "80")
    If Len(widthText) = 0 Then Exit Sub
    widthMM = ReadNumber(widthText, 20, 165)
    heightText = InputBox(U("0412 044B 0441 043E 0442 0430 0020 0448 0442 0440 0438 0445 043E 0432 002C 0020 043C 043C 0020 0028 0035 2013 0031 0030 0030 0029 003A"), "GS1-128", "25")
    If Len(heightText) = 0 Then Exit Sub
    barMM = ReadNumber(heightText, 5, 100)
    alignText = InputBox(U("0412 044B 0440 0430 0432 043D 0438 0432 0430 043D 0438 0435 0020 0430 0431 0437 0430 0446 0430 003A 0020 0031 0020 2014 0020 0441 043B 0435 0432 0430 002C 0020 0032 0020 2014 0020 043F 043E 0020 0446 0435 043D 0442 0440 0443 002C 0020 0033 0020 2014 0020 0441 043F 0440 0430 0432 0430 003A"), "GS1-128", "1")
    If Len(alignText) = 0 Then Exit Sub
    Select Case Trim$(alignText)
        Case "1": align = wdAlignParagraphLeft
        Case "2": align = wdAlignParagraphCenter
        Case "3": align = wdAlignParagraphRight
        Case Else: Err.Raise vbObjectError + 100, , U("0412 044B 0431 0435 0440 0438 0442 0435 0020 0031 002C 0020 0032 0020 0438 043B 0438 0020 0033 002E")
    End Select

    ' X is width / modules; 13 modules below the bars are reserved for HRI.
    totalHeight = barMM + 13# * widthMM / units
    svg = MakeSVG(codes, hri, units, barMM * units / widthMM)
    Randomize
    Do
        tmp = Environ$("TEMP") & "\gs1word_" & Format$(Now, "yyyymmddhhnnss") & "_" & CStr(Int(Rnd() * 1000000)) & ".svg"
    Loop While Len(Dir$(tmp)) > 0
    f = FreeFile
    Open tmp For Output As #f
    opened = True
    Print #f, svg
    Close #f
    opened = False

    Set r = Selection.Range.Duplicate
    r.Collapse wdCollapseEnd
    Set pic = ActiveDocument.InlineShapes.AddPicture(FileName:=tmp, LinkToFile:=False, SaveWithDocument:=True, Range:=r)
    pic.LockAspectRatio = False
    pic.Width = CentimetersToPoints(widthMM / 10#)
    pic.Height = CentimetersToPoints(totalHeight / 10#)
    pic.LockAspectRatio = True
    pic.Range.ParagraphFormat.Alignment = align
    Kill tmp
    tmp = ""
    Exit Sub
Failed:
    Dim message As String
    message = Err.Description
    On Error Resume Next
    If opened Then Close #f
    If Len(tmp) > 0 Then Kill tmp
    MsgBox message, vbExclamation, "GS1-128"
End Sub

' Parse explicit (AI)value elements. Brackets are delimiters, never encoded.
Private Sub ParseElements(ByVal inputText As String, ByRef data As String, ByRef hri As String)
    Dim pos As Long, closePos As Long, nextPos As Long, n As Long
    Dim ai As String, value As String, fixedLen As Long, maxLen As Long
    Dim numericOnly As Boolean, variable As Boolean, c As String, i As Long
    pos = 1: data = "": hri = ""
    Do While pos <= Len(inputText)
        If Mid$(inputText, pos, 1) <> "(" Then Err.Raise vbObjectError + 101, , U("041E 0436 0438 0434 0430 0435 0442 0441 044F 0020 0028 0041 0049 0029 0020 043D 0430 0020 043F 043E 0437 0438 0446 0438 0438 0020") & pos
        closePos = InStr(pos + 1, inputText, ")")
        If closePos = 0 Then Err.Raise vbObjectError + 102, , U("041D 0435 0020 043D 0430 0439 0434 0435 043D 0430 0020 0437 0430 043A 0440 044B 0432 0430 044E 0449 0430 044F 0020 0441 043A 043E 0431 043A 0430 0020 0041 0049 002E")
        ai = Mid$(inputText, pos + 1, closePos - pos - 1)
        nextPos = InStr(closePos + 1, inputText, "(")
        If nextPos = 0 Then nextPos = Len(inputText) + 1
        value = Mid$(inputText, closePos + 1, nextPos - closePos - 1)
        fixedLen = 0: maxLen = 0: numericOnly = True: variable = False
        Select Case ai
            Case "00": fixedLen = 18
            Case "01", "02": fixedLen = 14
            Case "11", "13", "15", "17": fixedLen = 6
            Case "10", "21": variable = True: maxLen = 20: numericOnly = False
            Case "30", "37": variable = True: maxLen = 8
            Case Else
                If Len(ai) = 4 And (Left$(ai, 3) = "310" Or Left$(ai, 3) = "320") And IsDigits(Right$(ai, 1)) And Right$(ai, 1) <= "5" Then
                    fixedLen = 6
                Else
                    Err.Raise vbObjectError + 103, , U("041D 0435 043F 043E 0434 0434 0435 0440 0436 0438 0432 0430 0435 043C 044B 0439 0020 0041 0049 003A 0020") & ai
                End If
        End Select
        n = Len(value)
        If (Not variable And n <> fixedLen) Or (variable And (n < 1 Or n > maxLen)) Then _
            Err.Raise vbObjectError + 104, , U("041D 0435 0432 0435 0440 043D 0430 044F 0020 0434 043B 0438 043D 0430 0020 0437 043D 0430 0447 0435 043D 0438 044F 0020 0041 0049 0020 0028") & ai & ")."
        If numericOnly Then
            If Not IsDigits(value) Then Err.Raise vbObjectError + 105, , "AI (" & ai & U("0029 003A 0020 0434 043E 043F 0443 0441 0442 0438 043C 044B 0020 0442 043E 043B 044C 043A 043E 0020 0446 0438 0444 0440 044B 002E")
        Else
            ' Deliberately restricted subset of GS1 character set 82.
            For i = 1 To n
                c = Mid$(value, i, 1)
                If InStr(1, "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-", c, vbBinaryCompare) = 0 Then _
                    Err.Raise vbObjectError + 106, , "AI (" & ai & U("0029 003A 0020 0434 043E 043F 0443 0441 0442 0438 043C 044B 0020 0442 043E 043B 044C 043A 043E 0020 043B 0430 0442 0438 043D 0441 043A 0438 0435 0020 0431 0443 043A 0432 044B 002C 0020 0446 0438 0444 0440 044B 0020 0438 0020 0434 0435 0444 0438 0441 002E")
            Next i
        End If
        If ai = "00" Or ai = "01" Or ai = "02" Then
            If Not ValidCheckDigit(value) Then Err.Raise vbObjectError + 107, , U("041D 0435 0432 0435 0440 043D 0430 044F 0020 043A 043E 043D 0442 0440 043E 043B 044C 043D 0430 044F 0020 0446 0438 0444 0440 0430 0020 0047 0053 0031 0020 0434 043B 044F 0020 0041 0049 0020 0028") & ai & ")."
        End If
        data = data & ai & value
        hri = hri & "(" & ai & ")" & value
        If variable And nextPos <= Len(inputText) Then data = data & FNC1
        pos = nextPos
    Loop
    If Len(data) = 0 Or Len(data) > 48 Then Err.Raise vbObjectError + 108, , U("0414 043B 0438 043D 0430 0020 0434 0430 043D 043D 044B 0445 0020 0434 043E 043B 0436 043D 0430 0020 0431 044B 0442 044C 0020 043E 0442 0020 0031 0020 0434 043E 0020 0034 0038 0020 0441 0438 043C 0432 043E 043B 043E 0432 002C 0020 0432 043A 043B 044E 0447 0430 044F 0020 0440 0430 0437 0434 0435 043B 0438 0442 0435 043B 0438 0020 0046 004E 0043 0031 002E")
End Sub

Private Function IsDigits(ByVal s As String) As Boolean
    Dim i As Long, a As Long
    If Len(s) = 0 Then Exit Function
    For i = 1 To Len(s)
        a = AscW(Mid$(s, i, 1))
        If a < 48 Or a > 57 Then Exit Function
    Next i
    IsDigits = True
End Function

Private Function ValidCheckDigit(ByVal s As String) As Boolean
    Dim i As Long, weight As Long, sum As Long
    weight = 3
    For i = Len(s) - 1 To 1 Step -1
        sum = sum + (AscW(Mid$(s, i, 1)) - 48) * weight
        If weight = 3 Then weight = 1 Else weight = 3
    Next i
    ValidCheckDigit = ((10 - (sum Mod 10)) Mod 10 = AscW(Right$(s, 1)) - 48)
End Function

' Code 128 C for pairs of digits, B for letters/odd digits. FNC1 is code 102.
Private Function Encode128(ByVal data As String) As Collection
    Dim result As New Collection, i As Long, run As Long, codeSet As String
    Dim c As String, checksum As Long, k As Long
    result.Add 105 ' Start C
    result.Add 102 ' GS1 FNC1 immediately after start
    codeSet = "C": i = 1
    Do While i <= Len(data)
        c = Mid$(data, i, 1)
        If c = FNC1 Then
            result.Add 102
            i = i + 1
        ElseIf codeSet = "C" Then
            If i < Len(data) And IsDigits(Mid$(data, i, 2)) Then
                result.Add CLng(Mid$(data, i, 2))
                i = i + 2
            Else
                result.Add 100 ' switch to B
                codeSet = "B"
            End If
        Else
            run = 0
            Do While i + run <= Len(data)
                If Not IsDigits(Mid$(data, i + run, 1)) Then Exit Do
                run = run + 1
            Loop
            If run >= 4 Then
                result.Add 99 ' switch to C
                codeSet = "C"
            Else
                result.Add AscW(c) - 32
                i = i + 1
            End If
        End If
    Loop
    checksum = CLng(result(1))
    For k = 2 To result.Count
        checksum = checksum + CLng(result(k)) * (k - 1)
    Next k
    result.Add checksum Mod 103
    result.Add 106 ' stop
    Set Encode128 = result
End Function

Private Function SymbolWidth(ByVal codes As Collection) As Long
    ' 10X quiet zone on each side, 11X per codeword, 13X stop.
    SymbolWidth = 20 + (codes.Count - 1) * 11 + 13
End Function

Private Function Patterns() As Variant
    Patterns = Split("212222 222122 222221 121223 121322 131222 122213 122312 132212 221213 221312 231212 " & _
        "112232 122132 122231 113222 123122 123221 223211 221132 221231 213212 223112 312131 " & _
        "311222 321122 321221 312212 322112 322211 212123 212321 232121 111323 131123 131321 " & _
        "112313 132113 132311 211313 231113 231311 112133 112331 132131 113123 113321 133121 " & _
        "313121 211331 231131 213113 213311 213131 311123 311321 331121 312113 312311 332111 " & _
        "314111 221411 431111 111224 111422 121124 121421 141122 141221 112214 112412 122114 " & _
        "122411 142112 142211 241211 221114 413111 241112 134111 111242 121142 121241 114212 " & _
        "124112 124211 411212 421112 421211 212141 214121 412121 111143 111341 131141 114113 " & _
        "114311 411113 411311 113141 114131 311141 411131 211412 211214 211232 2331112", " ")
End Function

Private Function MakeSVG(ByVal codes As Collection, ByVal hri As String, ByVal units As Long, ByVal barUnits As Double) As String
    Dim p As Variant, item As Variant, pattern As String, x As Long, w As Long, j As Long
    Dim s As String
    p = Patterns(): x = 10
    s = "<svg xmlns=""http://www.w3.org/2000/svg"" viewBox=""0 0 " & units & " " & Num(barUnits + 13#) & """>" & _
        "<rect width=""100%"" height=""100%"" fill=""white""/>" & _
        "<g fill=""black"" shape-rendering=""crispEdges"">"
    For Each item In codes
        pattern = p(CLng(item))
        For j = 1 To Len(pattern)
            w = CLng(Mid$(pattern, j, 1))
            If j Mod 2 = 1 Then s = s & "<rect x=""" & x & """ y=""0"" width=""" & w & """ height=""" & Num(barUnits) & """/>"
            x = x + w
        Next j
    Next item
    s = s & "</g><text x=""" & Num(units / 2#) & """ y=""" & Num(barUnits + 9#) & """ font-family=""Arial,sans-serif"" font-size=""7"" text-anchor=""middle"">" & hri & "</text></svg>"
    MakeSVG = s
End Function

Private Function Num(ByVal value As Double) As String
    Num = Replace$(CStr(value), ",", ".")
End Function

Private Function ReadNumber(ByVal s As String, ByVal lo As Double, ByVal hi As Double) As Double
    Dim decimalSep As String, normalized As String
    decimalSep = Mid$(CStr(1.5), 2, 1)
    normalized = Replace$(Replace$(Trim$(s), ".", decimalSep), ",", decimalSep)
    If Not IsNumeric(normalized) Then Err.Raise vbObjectError + 109, , U("0412 0432 0435 0434 0438 0442 0435 0020 0447 0438 0441 043B 043E 0020 0432 0020 043C 0438 043B 043B 0438 043C 0435 0442 0440 0430 0445 002E")
    ReadNumber = CDbl(normalized)
    If ReadNumber < lo Or ReadNumber > hi Then Err.Raise vbObjectError + 110, , U("0427 0438 0441 043B 043E 0020 0432 043D 0435 0020 0434 0438 0430 043F 0430 0437 043E 043D 0430 003A 0020") & lo & " - " & hi & " mm."
End Function

' Decode Unicode hex code points without depending on the VBA editor code page.
Private Function U(ByVal hexCodes As String) As String
    Dim parts As Variant, part As Variant
    parts = Split(hexCodes, " ")
    For Each part In parts
        U = U & ChrW$(CLng("&H" & part))
    Next part
End Function

' Run from Word's macro dialog to exercise the actual VBA encoder without inserting a picture.
Public Sub TestGS1128()
    Dim data As String, hri As String, codes As Collection, p As Variant
    Dim i As Long, sum As Long, j As Long
    On Error GoTo Failed
    ParseElements "(01)09506000134352(17)270531(10)ABC123", data, hri
    Check data = "01095060001343521727053110ABC123", "parse fixed/variable"
    Check hri = "(01)09506000134352(17)270531(10)ABC123", "HRI"
    Set codes = Encode128(data)
    CheckCodes codes, "105,102,1,9,50,60,0,13,43,52,17,27,5,31,10,100,33,34,35,17,18,19,23,106"
    ParseElements "(10)ABC(17)270531", data, hri
    Check data = "10ABC~17270531", "separator after variable AI"
    Set codes = Encode128(data)
    CheckCodes codes, "105,102,10,100,33,34,35,102,99,17,27,5,31,99,106"
    ParseElements "(10)A1(21)Z", data, hri
    Set codes = Encode128(data)
    CheckCodes codes, "105,102,10,100,33,17,102,18,17,58,80,106"
    Check Rejects("(01)09506000134353"), "GTIN check digit"
    Check Rejects("(17)12345"), "fixed length"
    Check Rejects("(3106)123456"), "invalid AI"
    Check Rejects("(10)A B"), "invalid character"
    p = Patterns()
    Check UBound(p) = 106, "pattern count"
    For i = 0 To 106
        sum = 0
        For j = 1 To Len(p(i))
            sum = sum + CLng(Mid$(p(i), j, 1))
        Next j
        If i = 106 Then
            Check Len(p(i)) = 7 And sum = 13, "stop pattern"
        Else
            Check Len(p(i)) = 6 And sum = 11, "pattern " & i
        End If
    Next i
    MsgBox "GS1-128 self-test: OK", vbInformation
    Exit Sub
Failed:
    MsgBox "GS1-128 self-test: " & Err.Description, vbCritical
End Sub

Private Sub Check(ByVal condition As Boolean, ByVal label As String)
    If Not condition Then Err.Raise vbObjectError + 111, , label
End Sub

Private Sub CheckCodes(ByVal codes As Collection, ByVal expected As String)
    Dim actual As String, c As Variant
    For Each c In codes
        If Len(actual) > 0 Then actual = actual & ","
        actual = actual & CStr(c)
    Next c
    Check actual = expected, "codewords: " & actual
End Sub

Private Function Rejects(ByVal text As String) As Boolean
    Dim data As String, hri As String
    On Error GoTo BadInput
    ParseElements text, data, hri
    Exit Function
BadInput:
    Rejects = True
End Function
