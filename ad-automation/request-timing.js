const formatDateTime = new Intl.DateTimeFormat('zh-CN', {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    fractionalSecondDigits: 3,
    hourCycle: 'h23',
});

function timeElement(timestamp) {
    const time = document.createElement('time');
    time.dateTime = new Date(timestamp).toISOString();
    time.textContent = formatDateTime.format(timestamp);
    return time;
}

function addTimingRow(list, label, value) {
    const row = document.createElement('div');
    row.className = 'ad-result-row';
    const term = document.createElement('dt');
    term.textContent = label;
    const details = document.createElement('dd');
    details.append(value);
    row.append(term, details);
    list.append(row);
}

export function trackAdRequest(send) {
    const requestedAt = Date.now();
    const start = performance.now();
    let returned = false;
    let finishedAt;
    let elapsedMs;
    const response = send().then(data => {
        returned = true;
        return data;
    }).finally(() => {
        finishedAt = Date.now();
        elapsedMs = Math.round(performance.now() - start);
    });

    function appendTiming(result) {
        const list = document.createElement('dl');
        list.className = 'ad-results ad-request-timing';
        list.lang = 'en';
        list.setAttribute('aria-label', 'Request timing');
        addTimingRow(list, 'Sent at', timeElement(requestedAt));
        addTimingRow(list, returned ? 'Returned at' : 'Ended at', timeElement(finishedAt));
        addTimingRow(list, 'Duration', `${elapsedMs} ms`);
        result.append(list);
    }

    return { response, appendTiming };
}
