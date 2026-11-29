records = df[df['Content'].str.contains('accepted request', case=False, na=False)]
RESULT = {'accepted': int(len(records))}
